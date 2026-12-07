/* ============================================================================
HOMURA · 桌面原生导入
----------------------------------------------------------------------------
系统选择器返回真实路径后，由 Rust 直接复制到 AppData 的原生存档目录，
避免大文件先进入 WebView Blob，再经 IPC 与 fs 插件二次搬运。
只接受 dialog 插件动态授权过的路径，并把所有写入限制在 native-sources 内。
========================================================================== */

use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

const SOURCE_ROOT: &str = "homura-native-sources";
const MAX_IMPORT_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_IMPORT_ARCHIVE_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const MAX_SCAN_ENTRIES: usize = 20_000;
const MAX_SCAN_ROOTS: usize = 4_096;
const MAX_SCAN_DEPTH: usize = 64;
const MAX_FILE_NAME_CHARS: usize = 180;
const MAX_FILE_NAME_BYTES: usize = 200;
#[cfg(any(windows, test))]
const WINDOWS_SAFE_MAX_PATH_UTF16: usize = 248;
#[cfg(any(windows, test))]
const WINDOWS_MIN_FILE_NAME_UTF16: usize = 32;

static STAGE_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedImportFile {
    native_path: String,
    name: String,
    size: u64,
    modified_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportScanFile {
    name: String,
    path: String,
    relative_path: String,
    size: u64,
    modified_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportScanResponse {
    files: Vec<ImportScanFile>,
}

fn native_error(code: &str, message: impl AsRef<str>) -> String {
    format!("{code}: {}", message.as_ref())
}

fn invalid_data(message: impl AsRef<str>) -> String {
    native_error("NATIVE_INVALID_DATA", message)
}

fn limit_exceeded(message: impl AsRef<str>) -> String {
    native_error("NATIVE_LIMIT_EXCEEDED", message)
}

fn security_limit(message: impl AsRef<str>) -> String {
    native_error("NATIVE_SECURITY_LIMIT", message)
}

fn command_failed(message: impl AsRef<str>) -> String {
    native_error("NATIVE_COMMAND_FAILED", message)
}

fn safe_book_segment(value: &str) -> String {
    let segment: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
                character
            } else {
                '_'
            }
        })
        .take(160)
        .collect();
    if segment.is_empty() || segment == "." || segment == ".." {
        "book".to_string()
    } else {
        segment
    }
}

fn fnv1a_32(bytes: &[u8]) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for &byte in bytes {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

fn split_file_extension(name: &str) -> (&str, &str) {
    let bytes = name.as_bytes();
    if bytes.len() > 11 && bytes[bytes.len() - 11..].eq_ignore_ascii_case(b".kepub.epub") {
        let split = bytes.len() - 11;
        return (&name[..split], &name[split..]);
    }
    if let Some(dot) = name.rfind('.') {
        if dot > 0 {
            let after = &name[dot + 1..];
            if (1..=16).contains(&after.len())
                && after.bytes().all(|byte| byte.is_ascii_alphanumeric())
            {
                return (&name[..dot], &name[dot..]);
            }
        }
    }
    (name, "")
}

fn safe_file_name_with_limits(
    value: &str,
    max_chars: usize,
    max_bytes: usize,
    max_utf16: usize,
) -> String {
    let base = Path::new(value)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("source");
    let sanitized: String = base
        .chars()
        .map(|character| {
            if character.is_control()
                || matches!(
                    character,
                    '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
            {
                '_'
            } else {
                character
            }
        })
        .collect();
    let sanitized = if sanitized.is_empty() || sanitized == "." || sanitized == ".." {
        "source".to_string()
    } else {
        sanitized
    };
    if sanitized.chars().count() <= max_chars
        && sanitized.len() <= max_bytes
        && sanitized.encode_utf16().count() <= max_utf16
    {
        return sanitized;
    }

    let (stem, ext) = split_file_extension(&sanitized);
    let suffix = format!("_{:08x}", fnv1a_32(sanitized.as_bytes()));
    let stem_max_chars = max_chars.saturating_sub(ext.chars().count() + suffix.len());
    let stem_max_bytes = max_bytes.saturating_sub(ext.len() + suffix.len());
    let stem_max_utf16 = max_utf16.saturating_sub(ext.encode_utf16().count() + suffix.len());
    let mut prefix_chars = 0usize;
    let mut prefix_bytes = 0usize;
    let mut prefix_utf16 = 0usize;
    let mut cut = 0usize;
    for ch in stem.chars() {
        let ch_bytes = ch.len_utf8();
        let ch_utf16 = ch.len_utf16();
        if prefix_chars + 1 > stem_max_chars
            || prefix_bytes + ch_bytes > stem_max_bytes
            || prefix_utf16 + ch_utf16 > stem_max_utf16
        {
            break;
        }
        prefix_chars += 1;
        prefix_bytes += ch_bytes;
        prefix_utf16 += ch_utf16;
        cut += ch_bytes;
    }
    let prefix = &stem[..cut];
    let prefix = if prefix.is_empty() || prefix == "." || prefix == ".." {
        "source"
    } else {
        prefix
    };
    format!("{prefix}{suffix}{ext}")
}

#[cfg(any(not(windows), test))]
fn safe_file_name(value: &str) -> String {
    safe_file_name_with_limits(value, MAX_FILE_NAME_CHARS, MAX_FILE_NAME_BYTES, usize::MAX)
}

#[cfg(any(windows, test))]
fn windows_filename_utf16_budget(target_dir: &Path) -> usize {
    let raw = target_dir.to_string_lossy();
    let dir_utf16 = if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        2 + unc.encode_utf16().count()
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.encode_utf16().count()
    } else {
        raw.encode_utf16().count()
    };
    WINDOWS_SAFE_MAX_PATH_UTF16
        .saturating_sub(dir_utf16.saturating_add(1))
        .clamp(WINDOWS_MIN_FILE_NAME_UTF16, MAX_FILE_NAME_CHARS)
}

fn modified_ms(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

fn is_supported_import_name(name: &str) -> bool {
    matches!(
        name.rsplit_once('.')
            .map(|(_, extension)| extension.to_ascii_lowercase())
            .as_deref(),
        Some(
            "epub"
                | "pdf"
                | "mobi"
                | "prc"
                | "azw"
                | "azw3"
                | "kf8"
                | "chm"
                | "cbz"
                | "zip"
                | "txt"
                | "md"
                | "jpg"
                | "jpeg"
                | "png"
                | "webp"
                | "gif"
                | "avif"
                | "bmp"
        )
    )
}

fn import_file_limit(name: &str) -> (u64, &'static str) {
    match name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .as_deref()
    {
        Some("epub" | "cbz" | "zip") => (MAX_IMPORT_ARCHIVE_BYTES, "单个压缩包超过 16 GiB"),
        _ => (MAX_IMPORT_FILE_BYTES, "单个导入文件超过 4 GiB"),
    }
}

fn is_hidden_name(name: &str) -> bool {
    name.starts_with('.') || name == "__MACOSX"
}

fn relative_path_string(path: &Path, base: &Path) -> Result<String, String> {
    let relative = path
        .strip_prefix(base)
        .map_err(|_| security_limit("扫描路径越过导入根目录"))?;
    let mut parts = Vec::new();
    for component in relative.components() {
        match component {
            Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
            _ => return Err(security_limit("扫描路径包含非法目录段")),
        }
    }
    if parts.is_empty() {
        return Err(invalid_data("扫描文件缺少相对路径"));
    }
    Ok(parts.join("/"))
}

#[cfg(windows)]
fn clear_readonly_file(path: &Path) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let mut permissions = metadata.permissions();
    if metadata.is_file() && permissions.readonly() {
        permissions.set_readonly(false);
        fs::set_permissions(path, permissions)?;
    }
    Ok(())
}

fn stage_import_path_to(
    data_root: &Path,
    book_id: &str,
    source_path: &Path,
) -> Result<StagedImportFile, String> {
    let source = source_path
        .canonicalize()
        .map_err(|error| invalid_data(format!("导入文件不存在：{error}")))?;
    let metadata = fs::metadata(&source)
        .map_err(|error| invalid_data(format!("无法读取导入文件：{error}")))?;
    if !metadata.is_file() {
        return Err(invalid_data("导入路径不是文件"));
    }
    let raw_name = source.file_name().unwrap_or_default().to_string_lossy();
    if !is_supported_import_name(&raw_name) {
        return Err(invalid_data("不支持的导入文件格式"));
    }
    let (max_bytes, limit_message) = import_file_limit(&raw_name);
    if metadata.len() > max_bytes {
        return Err(limit_exceeded(limit_message));
    }

    let book_segment = safe_book_segment(book_id);
    let source_root = data_root.join(SOURCE_ROOT);
    fs::create_dir_all(&source_root)
        .map_err(|error| command_failed(format!("创建原生存档目录失败：{error}")))?;
    let target_dir = source_root.join(&book_segment).join("source");
    fs::create_dir_all(&target_dir)
        .map_err(|error| command_failed(format!("创建书籍目录失败：{error}")))?;

    let canonical_root = source_root
        .canonicalize()
        .map_err(|error| command_failed(format!("原生存档目录不可用：{error}")))?;
    let canonical_target_dir = target_dir
        .canonicalize()
        .map_err(|error| command_failed(format!("书籍目录不可用：{error}")))?;
    if !canonical_target_dir.starts_with(&canonical_root) {
        return Err(security_limit("导入目标不在 HOMURA 存档目录内"));
    }

    #[cfg(windows)]
    let name = safe_file_name_with_limits(
        &raw_name,
        MAX_FILE_NAME_CHARS,
        MAX_FILE_NAME_BYTES,
        windows_filename_utf16_budget(&canonical_target_dir),
    );
    #[cfg(not(windows))]
    let name = safe_file_name(&raw_name);
    if !is_supported_import_name(&name) {
        return Err(invalid_data("不支持的导入文件格式"));
    }

    let target = canonical_target_dir.join(&name);
    let token = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = STAGE_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temporary = canonical_target_dir.join(format!(
        ".homura-import-{}-{token}-{seq}.part",
        std::process::id()
    ));

    let reader = File::open(&source)
        .map_err(|error| command_failed(format!("打开导入文件失败：{error}")))?;
    let writer = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|error| command_failed(format!("创建临时导入文件失败：{error}")))?;
    let result = (|| {
        let mut writer = writer;
        // 额外读一个字节检测复制期间增长，避免持续写入已经变化的源文件。
        let copied = io::copy(&mut reader.take(metadata.len() + 1), &mut writer)
            .map_err(|error| command_failed(format!("复制导入文件失败：{error}")))?;
        if copied > max_bytes {
            return Err(limit_exceeded(limit_message));
        }
        if copied != metadata.len() {
            return Err(command_failed("复制后的文件大小不一致"));
        }
        writer
            .sync_all()
            .map_err(|error| command_failed(format!("刷新导入文件失败：{error}")))?;
        let staged_size = writer
            .metadata()
            .map_err(|error| command_failed(format!("读取临时导入文件信息失败：{error}")))?
            .len();
        if staged_size != copied {
            return Err(command_failed("原生存档回读大小不一致"));
        }
        drop(writer);
        #[cfg(windows)]
        clear_readonly_file(&target)
            .map_err(|error| command_failed(format!("无法解除旧导入文件的只读属性：{error}")))?;
        fs::rename(&temporary, &target)
            .map_err(|error| command_failed(format!("提交导入文件失败：{error}")))?;
        Ok(staged_size)
    })();
    let staged_size = result.inspect_err(|_| {
        let _ = fs::remove_file(&temporary);
    })?;

    Ok(StagedImportFile {
        native_path: format!("{SOURCE_ROOT}/{book_segment}/source/{name}"),
        name,
        size: staged_size,
        modified_ms: modified_ms(&metadata),
    })
}

fn collect_import_files(
    root: &Path,
    base: &Path,
    current: &Path,
    depth: usize,
    files: &mut Vec<ImportScanFile>,
) -> Result<(), String> {
    if depth > MAX_SCAN_DEPTH {
        return Err(limit_exceeded("导入目录层级过深"));
    }
    let entries = fs::read_dir(current)
        .map_err(|error| command_failed(format!("读取导入目录失败：{error}")))?;
    for entry in entries {
        let entry =
            entry.map_err(|error| command_failed(format!("读取导入目录条目失败：{error}")))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_hidden_name(&name) {
            continue;
        }
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path)
            .map_err(|error| command_failed(format!("读取导入文件信息失败：{error}")))?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            collect_import_files(root, base, &path, depth + 1, files)?;
            continue;
        }
        if !metadata.is_file() || !is_supported_import_name(&name) {
            continue;
        }
        if files.len() >= MAX_SCAN_ENTRIES {
            return Err(limit_exceeded("导入文件数量过多"));
        }
        let canonical = path
            .canonicalize()
            .map_err(|error| invalid_data(format!("导入文件不存在：{error}")))?;
        if !canonical.starts_with(root) {
            return Err(security_limit("导入文件越过扫描目录"));
        }
        files.push(ImportScanFile {
            name,
            path: canonical.to_string_lossy().into_owned(),
            relative_path: relative_path_string(&canonical, base)?,
            size: metadata.len(),
            modified_ms: modified_ms(&metadata),
        });
    }
    Ok(())
}

fn scan_import_paths_from(paths: &[PathBuf]) -> Result<ImportScanResponse, String> {
    if paths.is_empty() {
        return Ok(ImportScanResponse { files: Vec::new() });
    }
    if paths.len() > MAX_SCAN_ROOTS {
        return Err(limit_exceeded("一次选择的导入路径过多"));
    }

    let mut files = Vec::new();
    for raw_path in paths {
        let root = raw_path
            .canonicalize()
            .map_err(|error| invalid_data(format!("导入路径不存在：{error}")))?;
        let metadata = fs::metadata(&root)
            .map_err(|error| invalid_data(format!("无法读取导入路径：{error}")))?;
        if metadata.is_file() {
            let name = root
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            if !is_supported_import_name(&name) {
                continue;
            }
            if files.len() >= MAX_SCAN_ENTRIES {
                return Err(limit_exceeded("导入文件数量过多"));
            }
            let base = root.parent().unwrap_or_else(|| Path::new(""));
            files.push(ImportScanFile {
                name,
                path: root.to_string_lossy().into_owned(),
                relative_path: relative_path_string(&root, base)?,
                size: metadata.len(),
                modified_ms: modified_ms(&metadata),
            });
        } else if metadata.is_dir() {
            let base = root.parent().unwrap_or(&root);
            collect_import_files(&root, base, &root, 0, &mut files)?;
        } else {
            return Err(invalid_data("导入路径既不是文件也不是目录"));
        }
    }

    files.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    Ok(ImportScanResponse { files })
}

fn ensure_import_scope(app: &AppHandle, path: &Path) -> Result<(), String> {
    let scope = app
        .try_fs_scope()
        .ok_or_else(|| command_failed("文件系统授权不可用"))?;
    if !scope.is_allowed(path) {
        return Err(security_limit("导入路径未由系统选择器授权"));
    }
    Ok(())
}

#[tauri::command(async, rename = "stageImportPath")]
pub async fn stage_import_path(
    app: AppHandle,
    book_id: String,
    source_path: String,
) -> Result<StagedImportFile, String> {
    let source = PathBuf::from(&source_path);
    ensure_import_scope(&app, &source)?;
    let data_root = app
        .path()
        .app_data_dir()
        .map_err(|error| command_failed(format!("无法定位 AppData：{error}")))?;
    tauri::async_runtime::spawn_blocking(move || {
        stage_import_path_to(&data_root, &book_id, &source)
    })
    .await
    .map_err(|error| command_failed(format!("原生导入任务失败：{error}")))?
}

#[tauri::command(async, rename = "scanImportPaths")]
pub async fn scan_import_paths(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<ImportScanResponse, String> {
    let roots: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    for root in &roots {
        ensure_import_scope(&app, root)?;
    }
    tauri::async_runtime::spawn_blocking(move || scan_import_paths_from(&roots))
        .await
        .map_err(|error| command_failed(format!("原生导入扫描失败：{error}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let sequence = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "homura-native-import-{label}-{}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn scans_and_stages_paths_with_spaces_and_literal_special_characters() {
        let data_root = temp_dir("app data 中文");
        let source_root = temp_dir("source folder 中文");
        let folder = source_root.join("[作者] 第一 卷");
        fs::create_dir_all(&folder).unwrap();
        let name = "正文 %20 # +.txt";
        let source = folder.join(name);
        let bytes = "第一章\n带空格路径的导入正文".as_bytes();
        fs::write(&source, bytes).unwrap();

        for (index, selected) in [folder, source.clone()].into_iter().enumerate() {
            let scan = scan_import_paths_from(&[selected]).unwrap();
            assert_eq!(scan.files.len(), 1);
            assert_eq!(scan.files[0].name, name);
            let scanned = PathBuf::from(&scan.files[0].path);
            assert_eq!(scanned, source.canonicalize().unwrap());
            let staged =
                stage_import_path_to(&data_root, &format!("book-{index}"), &scanned).unwrap();
            assert_eq!(staged.name, name);
            assert_eq!(fs::read(data_root.join(staged.native_path)).unwrap(), bytes);
        }

        assert_eq!(fs::read(&source).unwrap(), bytes);
        let _ = fs::remove_dir_all(data_root);
        let _ = fs::remove_dir_all(source_root);
    }

    #[cfg(windows)]
    #[test]
    fn windows_import_flush_uses_writable_handle_with_or_without_spaces() {
        let data_root = temp_dir("flush-app-data");
        let source_root = temp_dir("flush-source");
        let bytes = b"Windows import flush regression";

        for (index, name) in ["book.txt", "book with spaces.txt"].into_iter().enumerate() {
            let source = source_root.join(name);
            fs::write(&source, bytes).unwrap();

            let staged =
                stage_import_path_to(&data_root, &format!("book-{index}"), &source).unwrap();
            assert_eq!(staged.name, name);
            assert_eq!(staged.size, bytes.len() as u64);
            assert_eq!(fs::read(data_root.join(staged.native_path)).unwrap(), bytes);
            assert_eq!(fs::read(&source).unwrap(), bytes);
        }

        let _ = fs::remove_dir_all(data_root);
        let _ = fs::remove_dir_all(source_root);
    }

    #[test]
    fn stages_import_inside_native_storage() {
        let data_root = temp_dir("stage");
        let source_root = temp_dir("source");
        let source = source_root.join("[测试] 第一卷.kepub.epub");
        fs::write(&source, b"epub bytes").unwrap();

        let staged = stage_import_path_to(&data_root, "../book-1", &source).unwrap();
        assert_eq!(
            staged.native_path,
            "homura-native-sources/.._book-1/source/[测试] 第一卷.kepub.epub"
        );
        assert_eq!(staged.size, 10);
        let stored = data_root.join(&staged.native_path);
        assert_eq!(fs::read(stored).unwrap(), b"epub bytes");

        let _ = fs::remove_dir_all(data_root);
        let _ = fs::remove_dir_all(source_root);
    }

    #[test]
    fn scans_supported_files_and_skips_hidden_temporary_and_symlink_entries() {
        let root = temp_dir("scan");
        let source_root = root.parent().unwrap().join(format!(
            "{}-source",
            root.file_name().unwrap().to_string_lossy()
        ));
        fs::create_dir_all(root.join("nested")).unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        fs::create_dir_all(root.join("__MACOSX")).unwrap();
        fs::write(root.join("01.epub"), b"a").unwrap();
        fs::write(root.join("02.CBZ"), b"bb").unwrap();
        fs::write(root.join("notes.tmp"), b"tmp").unwrap();
        fs::write(root.join("nested/003.jpg"), b"jpg").unwrap();
        fs::write(root.join(".hidden/secret.epub"), b"hidden").unwrap();
        fs::write(root.join("__MACOSX/ignored.epub"), b"ignored").unwrap();

        let scan = scan_import_paths_from(&[root.clone()]).unwrap();
        let relative: Vec<String> = scan
            .files
            .iter()
            .map(|file| file.relative_path.clone())
            .collect();
        let prefix = root.file_name().unwrap().to_string_lossy();
        assert_eq!(
            relative,
            vec![
                format!("{prefix}/01.epub"),
                format!("{prefix}/02.CBZ"),
                format!("{prefix}/nested/003.jpg"),
            ]
        );
        assert_eq!(scan.files[1].size, 2);

        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(source_root);
    }

    #[test]
    fn rejects_unsupported_extension_and_keeps_destination_segments_safe() {
        let data_root = temp_dir("safe");
        let source_root = temp_dir("unsafe");
        let source = source_root.join("evil.tmp");
        fs::write(&source, b"no").unwrap();
        assert!(stage_import_path_to(&data_root, "book", &source)
            .unwrap_err()
            .starts_with("NATIVE_INVALID_DATA"));
        let long_invalid = source_root.join(format!("{}.pdf.tmp", "a".repeat(200)));
        fs::write(&long_invalid, b"no").unwrap();
        assert!(stage_import_path_to(&data_root, "book", &long_invalid)
            .unwrap_err()
            .starts_with("NATIVE_INVALID_DATA"));
        let long_ext = source_root.join(format!("{}.pdf.invalidlongextension", "b".repeat(200)));
        fs::write(&long_ext, b"no").unwrap();
        assert!(stage_import_path_to(&data_root, "book", &long_ext)
            .unwrap_err()
            .starts_with("NATIVE_INVALID_DATA"));
        assert_eq!(safe_book_segment(".."), "book");
        assert_eq!(safe_file_name("../../ok.epub"), "ok.epub");
        assert_eq!(safe_file_name(".."), "source");

        let _ = fs::remove_dir_all(data_root);
        let _ = fs::remove_dir_all(source_root);
    }

    #[test]
    fn preserves_extension_and_byte_limit_when_staging_long_filenames() {
        let data_root = temp_dir("long-stage");
        let source_root = temp_dir("long-source");

        let long_ascii_name = format!("{}.pdf", "A".repeat(220));
        let long_ascii_path = source_root.join(&long_ascii_name);
        fs::write(&long_ascii_path, b"%PDF-1.6 ascii").unwrap();
        let staged_ascii =
            stage_import_path_to(&data_root, "book-ascii", &long_ascii_path).unwrap();
        assert!(staged_ascii.name.ends_with(".pdf"));
        assert!(staged_ascii.name.chars().count() <= MAX_FILE_NAME_CHARS);
        assert!(staged_ascii.name.len() <= MAX_FILE_NAME_BYTES);
        assert_eq!(
            fs::read(data_root.join(&staged_ascii.native_path)).unwrap(),
            b"%PDF-1.6 ascii"
        );

        let long_cjk_name = format!("{}.pdf", "汉".repeat(75));
        let long_cjk_path = source_root.join(&long_cjk_name);
        fs::write(&long_cjk_path, b"%PDF-1.3 cjk").unwrap();
        let staged_cjk = stage_import_path_to(&data_root, "book-cjk", &long_cjk_path).unwrap();
        assert!(staged_cjk.name.ends_with(".pdf"));
        assert!(staged_cjk.name.chars().count() <= MAX_FILE_NAME_CHARS);
        assert!(staged_cjk.name.len() <= MAX_FILE_NAME_BYTES);
        assert_eq!(
            fs::read(data_root.join(&staged_cjk.native_path)).unwrap(),
            b"%PDF-1.3 cjk"
        );

        let mixed_name = format!(
            "{} -- {}.pdf",
            "古文书学研究初编".repeat(5),
            "M".repeat(100)
        );
        let mixed_path = source_root.join(&mixed_name);
        fs::write(&mixed_path, b"%PDF-1.3 mixed").unwrap();
        let staged_mixed = stage_import_path_to(&data_root, "book-mixed", &mixed_path).unwrap();
        assert!(staged_mixed.name.ends_with(".pdf"));
        assert!(staged_mixed.name.chars().count() <= MAX_FILE_NAME_CHARS);
        assert!(staged_mixed.name.len() <= MAX_FILE_NAME_BYTES);

        let kepub = safe_file_name(&format!("{}.KEPUB.EPUB", "k".repeat(210)));
        assert!(kepub.ends_with(".KEPUB.EPUB"));
        assert!(kepub.chars().count() <= MAX_FILE_NAME_CHARS);
        assert!(kepub.len() <= MAX_FILE_NAME_BYTES);

        let img_a = safe_file_name(&format!("{}1.jpg", "p".repeat(190)));
        let img_b = safe_file_name(&format!("{}2.jpg", "p".repeat(190)));
        assert_ne!(img_a, img_b);
        assert!(img_a.ends_with(".jpg"));
        assert!(img_b.ends_with(".jpg"));

        let _ = fs::remove_dir_all(data_root);
        let _ = fs::remove_dir_all(source_root);
    }

    #[test]
    fn raises_only_archive_import_limit() {
        assert_eq!(import_file_limit("book.CBZ").0, MAX_IMPORT_ARCHIVE_BYTES);
        assert_eq!(
            import_file_limit("book.kepub.epub").0,
            MAX_IMPORT_ARCHIVE_BYTES
        );
        assert_eq!(import_file_limit("book.zip").0, MAX_IMPORT_ARCHIVE_BYTES);
        assert_eq!(import_file_limit("book.pdf").0, MAX_IMPORT_FILE_BYTES);
    }

    #[test]
    fn stages_readonly_source_and_replaces_readonly_target() {
        let data_root = temp_dir("readonly-stage");
        let source_root = temp_dir("readonly-source");
        let source = source_root.join("sample.pdf");
        fs::write(&source, b"%PDF-1.7 first").unwrap();
        let mut src_perms = fs::metadata(&source).unwrap().permissions();
        src_perms.set_readonly(true);
        fs::set_permissions(&source, src_perms).unwrap();

        let staged = stage_import_path_to(&data_root, "pdf_ro", &source).unwrap();
        let stored = data_root.join(&staged.native_path);
        assert_eq!(fs::read(&stored).unwrap(), b"%PDF-1.7 first");
        assert!(!fs::metadata(&stored).unwrap().permissions().readonly());

        let mut dst_perms = fs::metadata(&stored).unwrap().permissions();
        dst_perms.set_readonly(true);
        fs::set_permissions(&stored, dst_perms).unwrap();

        #[cfg(windows)]
        clear_readonly_file(&source).unwrap();
        fs::remove_file(&source).unwrap();
        fs::write(&source, b"%PDF-1.7 second").unwrap();
        let mut src_perms2 = fs::metadata(&source).unwrap().permissions();
        src_perms2.set_readonly(true);
        fs::set_permissions(&source, src_perms2).unwrap();

        let staged2 = stage_import_path_to(&data_root, "pdf_ro", &source).unwrap();
        assert_eq!(
            fs::read(data_root.join(&staged2.native_path)).unwrap(),
            b"%PDF-1.7 second"
        );

        #[cfg(windows)]
        clear_readonly_file(&source).unwrap();
        let _ = fs::remove_dir_all(data_root);
        let _ = fs::remove_dir_all(source_root);
    }

    #[test]
    fn limits_windows_filename_utf16_budget_for_long_pdf_names() {
        let target_dir = Path::new(
            r"\\?\C:\Users\Administrator\AppData\Roaming\com.homura.reader\homura-native-sources\pdf_12345678-1234-1234-1234-1234567890ab\source",
        );
        let budget = windows_filename_utf16_budget(target_dir);
        assert!(budget >= WINDOWS_MIN_FILE_NAME_UTF16);
        assert!(budget < MAX_FILE_NAME_CHARS);

        let long_a = "乾隆时期清朝与哈萨克诸部关系研究（郭文忠） -- 中国社会科学出版社 -- 9787500499999 -- Anna’s Archive (z-library.sk, 1lib.sk, z-lib.sk) 补充卷一.pdf";
        let long_b = "乾隆时期清朝与哈萨克诸部关系研究（郭文忠） -- 中国社会科学出版社 -- 9787500499999 -- Anna’s Archive (z-library.sk, 1lib.sk, z-lib.sk) 补充卷二.pdf";
        let safe_a =
            safe_file_name_with_limits(long_a, MAX_FILE_NAME_CHARS, MAX_FILE_NAME_BYTES, budget);
        let safe_b =
            safe_file_name_with_limits(long_b, MAX_FILE_NAME_CHARS, MAX_FILE_NAME_BYTES, budget);

        assert!(safe_a.ends_with(".pdf"));
        assert!(safe_b.ends_with(".pdf"));
        assert_ne!(safe_a, safe_b);
        assert!(safe_a.encode_utf16().count() <= budget);

        let stripped_dir = r"C:\Users\Administrator\AppData\Roaming\com.homura.reader\homura-native-sources\pdf_12345678-1234-1234-1234-1234567890ab\source";
        let full_utf16 = stripped_dir.encode_utf16().count() + 1 + safe_a.encode_utf16().count();
        assert!(full_utf16 <= WINDOWS_SAFE_MAX_PATH_UTF16);
    }
}
