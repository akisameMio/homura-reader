/* ============================================================================
HOMURA · 原生 CHM 文档通道
----------------------------------------------------------------------------
桌面端与 Android 共用的 CHM 解析通道：基于 libchm 按需读取 ITSF/ITSP 目录、
/#SYSTEM 元数据、HHC 目录、HTML 文本批次与图片/CSS 二进制资源。
所有路径对外统一去掉前导 `/` 并以 `/` 分隔，内部按大小写不敏感映射回原始条目。
========================================================================== */

use base64::{engine::general_purpose::STANDARD, Engine as _};
use encoding_rs::{
    Encoding, BIG5, EUC_KR, GB18030, SHIFT_JIS, UTF_16BE, UTF_16LE, UTF_8, WINDOWS_1250,
    WINDOWS_1251, WINDOWS_1252, WINDOWS_1253, WINDOWS_1254, WINDOWS_1255, WINDOWS_1256,
    WINDOWS_1257, WINDOWS_1258, WINDOWS_874,
};
use libchm::{ChmError, ChmFile, Entry, EntrySel};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};

use crate::native_reference;

const SOURCE_ROOT: &str = "homura-native-sources";
const MAX_CHM_FILE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_CHM_ENTRIES: usize = 65_536;
const MAX_CHM_TEXT_ENTRY_BYTES: u64 = 16 * 1024 * 1024;
const MAX_CHM_TEXT_BATCH_BYTES: u64 = 32 * 1024 * 1024;
const MAX_CHM_TEXT_BATCH_PATHS: usize = 2_000;
const MAX_CHM_BINARY_ENTRY_BYTES: u64 = 32 * 1024 * 1024;
const META_SCAN_LIMIT: usize = 4096;

#[derive(Clone, Debug)]
struct SessionEntry {
    normalized_path: String,
    entry: Entry,
}

#[derive(Debug)]
struct ChmSession {
    book_id: String,
    chm: Mutex<ChmFile>,
    entries_by_key: HashMap<String, SessionEntry>,
    lcid: Option<u32>,
    closed: AtomicBool,
}

#[derive(Default)]
pub struct ChmArchiveState {
    sessions: Arc<Mutex<HashMap<String, Arc<ChmSession>>>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChmHtmlEntry {
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChmImageEntry {
    pub path: String,
    pub size: u64,
    pub mime: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeChmOpenResult {
    pub archive_id: String,
    pub title: Option<String>,
    pub lcid: Option<u32>,
    pub home_path: Option<String>,
    pub hhc_path: Option<String>,
    pub hhc_text: Option<String>,
    pub cover_path: Option<String>,
    pub html_entries: Vec<ChmHtmlEntry>,
    pub image_entries: Vec<ChmImageEntry>,
    pub css_entries: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChmTextEntry {
    pub path: String,
    pub text: String,
    pub size: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChmTextBatchResponse {
    pub texts: Vec<ChmTextEntry>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChmBinaryResponse {
    pub path: String,
    pub mime: String,
    pub size: u64,
    pub bytes_base64: String,
}

#[derive(Debug, Default, PartialEq, Eq)]
struct SystemMetadata {
    hhc_path: Option<String>,
    home_path: Option<String>,
    title: Option<String>,
    lcid: Option<u32>,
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

fn unsupported(message: impl AsRef<str>) -> String {
    native_error("NATIVE_UNSUPPORTED", message)
}

fn command_failed(message: impl AsRef<str>) -> String {
    native_error("NATIVE_COMMAND_FAILED", message)
}

fn security_limit(message: impl AsRef<str>) -> String {
    native_error("NATIVE_SECURITY_LIMIT", message)
}

fn map_chm_error(error: ChmError) -> String {
    match error {
        ChmError::NotFound(path) => invalid_data(format!("CHM 条目不存在：{path}")),
        ChmError::NoCompression => unsupported("CHM 缺少可用的压缩数据段"),
        ChmError::BadItsf
        | ChmError::BadItsp
        | ChmError::BadPmgl
        | ChmError::BadPmgi
        | ChmError::BadLzxc
        | ChmError::BadResetTable
        | ChmError::Lzx(_)
        | ChmError::PathTooLong
        | ChmError::Utf8(_)
        | ChmError::Overflow => invalid_data(format!("CHM 文件格式损坏：{error}")),
        ChmError::Io(io_error) => match io_error.kind() {
            ErrorKind::NotFound | ErrorKind::UnexpectedEof | ErrorKind::InvalidData => {
                invalid_data(format!("CHM 文件读取失败：{io_error}"))
            }
            _ => command_failed(format!("读取 CHM 文件失败：{io_error}")),
        },
    }
}

fn resolve_chm_path_in_root(data_root: &Path, raw_path: &str) -> Result<PathBuf, String> {
    if raw_path.trim().is_empty() {
        return Err(invalid_data("缺少 CHM 文件路径"));
    }
    let source_root = data_root
        .join(SOURCE_ROOT)
        .canonicalize()
        .map_err(|error| invalid_data(format!("原生存档目录不可用：{error}")))?;
    let candidate = Path::new(raw_path);
    let candidate = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        data_root.join(candidate)
    };
    let file = candidate
        .canonicalize()
        .map_err(|error| invalid_data(format!("CHM 文件不存在：{error}")))?;
    if !file.starts_with(&source_root) {
        return Err(security_limit("CHM 路径不在 HOMURA 存档目录内"));
    }
    if !file.is_file() {
        return Err(invalid_data("CHM 路径不是文件"));
    }
    Ok(file)
}

fn resolve_chm_file(app: &AppHandle, raw_path: &str) -> Result<PathBuf, String> {
    if let Some(reference_path) = native_reference::resolve_archive_spec(app, raw_path)? {
        return Ok(reference_path);
    }
    let data_root = app
        .path()
        .app_data_dir()
        .map_err(|error| command_failed(format!("无法定位 AppData：{error}")))?;
    resolve_chm_path_in_root(&data_root, raw_path)
}

fn normalize_chm_path(raw: &str) -> String {
    let replaced = raw.trim().replace('\\', "/");
    let mut current = replaced.as_str();
    loop {
        if let Some(rest) = current.strip_prefix('/') {
            current = rest;
        } else if let Some(rest) = current.strip_prefix("./") {
            current = rest;
        } else {
            break;
        }
    }
    if !current.contains("//") {
        return current.to_string();
    }
    current
        .split('/')
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

fn lookup_key(raw: &str) -> String {
    normalize_chm_path(raw).to_lowercase()
}

fn strip_query_and_fragment(raw: &str) -> &str {
    let before_fragment = raw.split('#').next().unwrap_or(raw);
    before_fragment.split('?').next().unwrap_or(before_fragment)
}

fn extension_lower(path: &str) -> Option<String> {
    let basename = path.rsplit('/').next().unwrap_or(path);
    let (_, ext) = basename.rsplit_once('.')?;
    if ext.is_empty() {
        None
    } else {
        Some(ext.to_ascii_lowercase())
    }
}

fn is_html_ext(ext: &str) -> bool {
    matches!(ext, "html" | "htm" | "xhtml" | "shtm" | "shtml")
}

fn is_image_ext(ext: &str) -> bool {
    matches!(
        ext,
        "jpg" | "jpeg" | "jfif" | "png" | "gif" | "bmp" | "webp" | "svg"
    )
}

fn mime_for_chm(path: &str) -> &'static str {
    match extension_lower(path).as_deref() {
        Some("jpg" | "jpeg" | "jfif") => "image/jpeg",
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("css") => "text/css",
        Some("html" | "htm" | "xhtml" | "shtm" | "shtml") => "text/html",
        _ => "application/octet-stream",
    }
}

fn is_cover_basename(path: &str) -> bool {
    let basename = path.rsplit('/').next().unwrap_or(path);
    let Some((stem, ext)) = basename.rsplit_once('.') else {
        return false;
    };
    stem.eq_ignore_ascii_case("cover")
        && matches!(
            ext.to_ascii_lowercase().as_str(),
            "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp"
        )
}

fn natural_order(left: &str, right: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;

    let left_chars: Vec<char> = left.chars().collect();
    let right_chars: Vec<char> = right.chars().collect();
    let mut left_index = 0usize;
    let mut right_index = 0usize;

    while left_index < left_chars.len() && right_index < right_chars.len() {
        let left_char = left_chars[left_index];
        let right_char = right_chars[right_index];
        if left_char.is_ascii_digit() && right_char.is_ascii_digit() {
            let left_start = left_index;
            let right_start = right_index;
            while left_index < left_chars.len() && left_chars[left_index].is_ascii_digit() {
                left_index += 1;
            }
            while right_index < right_chars.len() && right_chars[right_index].is_ascii_digit() {
                right_index += 1;
            }
            let left_number = &left_chars[left_start..left_index];
            let right_number = &right_chars[right_start..right_index];
            let left_trimmed = match left_number.iter().position(|character| *character != '0') {
                Some(offset) => &left_number[offset..],
                None => &left_number[left_number.len().saturating_sub(1)..],
            };
            let right_trimmed = match right_number.iter().position(|character| *character != '0') {
                Some(offset) => &right_number[offset..],
                None => &right_number[right_number.len().saturating_sub(1)..],
            };
            match left_trimmed.len().cmp(&right_trimmed.len()) {
                Ordering::Equal => {}
                other => return other,
            }
            match left_trimmed.cmp(right_trimmed) {
                Ordering::Equal => {}
                other => return other,
            }
        } else {
            let left_lower = left_char.to_lowercase().collect::<String>();
            let right_lower = right_char.to_lowercase().collect::<String>();
            match left_lower.cmp(&right_lower) {
                Ordering::Equal => {}
                other => return other,
            }
            left_index += 1;
            right_index += 1;
        }
    }

    (left_chars.len() - left_index).cmp(&(right_chars.len() - right_index))
}

fn is_charset_boundary(byte: u8) -> bool {
    byte.is_ascii_whitespace() || matches!(byte, b';' | b'"' | b'\'' | b'=' | b'/' | b'<')
}

fn label_to_encoding(label: &str) -> Option<&'static Encoding> {
    let clean =
        label.trim_matches(|c: char| c.is_ascii_whitespace() || matches!(c, '"' | '\'' | '='));
    if clean.is_empty() {
        return None;
    }
    let lower = clean.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "gb2312" | "gbk" | "x-gbk" | "cp936" | "ms936" | "chinese" | "csgb2312"
    ) {
        return Some(GB18030);
    }
    let encoding = Encoding::for_label(lower.as_bytes())?;
    // 若在前 4 KB 中命中了 ASCII 形式的 <meta ... charset=utf-16>，说明字节流本身兼容 ASCII，按 UTF-8 解码避免乱码。
    if encoding == UTF_16LE || encoding == UTF_16BE {
        Some(UTF_8)
    } else {
        Some(encoding)
    }
}

fn extract_meta_charset(bytes: &[u8]) -> Option<&'static Encoding> {
    let head = &bytes[..bytes.len().min(META_SCAN_LIMIT)];
    let mut pos = 0usize;
    while pos + 5 <= head.len() {
        if head[pos] == b'<'
            && head[pos + 1..pos + 5].eq_ignore_ascii_case(b"meta")
            && head
                .get(pos + 5)
                .is_some_and(|b| b.is_ascii_whitespace() || *b == b'/')
        {
            let tag_start = pos + 5;
            let Some(rel_end) = head[tag_start..].iter().position(|&b| b == b'>') else {
                break;
            };
            let tag = &head[tag_start..tag_start + rel_end];
            if let Some(encoding) = parse_charset_in_meta_tag(tag) {
                return Some(encoding);
            }
            pos = tag_start + rel_end + 1;
        } else {
            pos += 1;
        }
    }
    None
}

fn parse_charset_in_meta_tag(tag: &[u8]) -> Option<&'static Encoding> {
    let mut i = 0usize;
    while i + 7 <= tag.len() {
        let at_boundary = i == 0 || is_charset_boundary(tag[i - 1]);
        if at_boundary && tag[i..i + 7].eq_ignore_ascii_case(b"charset") {
            let mut j = i + 7;
            while j < tag.len() && tag[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < tag.len() && tag[j] == b'=' {
                while j < tag.len() && tag[j] == b'=' {
                    j += 1;
                }
                while j < tag.len() && tag[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j >= tag.len() {
                    return None;
                }
                let value_bytes = if matches!(tag[j], b'"' | b'\'') {
                    let quote = tag[j];
                    j += 1;
                    while j < tag.len() && (tag[j] == b'=' || tag[j].is_ascii_whitespace()) {
                        j += 1;
                    }
                    let start = j;
                    while j < tag.len() && tag[j] != quote && tag[j] != b';' {
                        j += 1;
                    }
                    &tag[start..j]
                } else {
                    let start = j;
                    while j < tag.len()
                        && !tag[j].is_ascii_whitespace()
                        && !matches!(tag[j], b';' | b'"' | b'\'' | b'/')
                    {
                        j += 1;
                    }
                    &tag[start..j]
                };
                if let Ok(label) = std::str::from_utf8(value_bytes) {
                    if let Some(encoding) = label_to_encoding(label) {
                        return Some(encoding);
                    }
                }
            }
        }
        i += 1;
    }
    None
}

fn encoding_for_lcid(lcid: u32) -> Option<&'static Encoding> {
    match lcid {
        0x0804 | 0x1004 => Some(GB18030),
        0x0404 | 0x0C04 | 0x1404 => Some(BIG5),
        0x0411 => Some(SHIFT_JIS),
        0x0412 => Some(EUC_KR),
        0x040D => Some(WINDOWS_1255),
        0x0419 | 0x0422 | 0x0423 | 0x0402 | 0x0C1A => Some(WINDOWS_1251),
        0x0415 | 0x0405 | 0x040E | 0x0418 | 0x041B | 0x0424 | 0x041A => Some(WINDOWS_1250),
        0x0408 => Some(WINDOWS_1253),
        0x041F => Some(WINDOWS_1254),
        0x0401 => Some(WINDOWS_1256),
        0x0425 | 0x0426 | 0x0427 => Some(WINDOWS_1257),
        0x042A => Some(WINDOWS_1258),
        0x041E => Some(WINDOWS_874),
        0x0409 | 0x0809 | 0x0C09 | 0x1009 | 0x1409 | 0x1809 | 0x040C | 0x080C | 0x0C0C | 0x100C
        | 0x040A | 0x080A | 0x0C0A | 0x0410 | 0x0407 | 0x0807 | 0x0C07 | 0x0416 | 0x0816
        | 0x0413 | 0x0813 | 0x041D | 0x0406 | 0x0414 | 0x0814 | 0x040B | 0x040F => {
            Some(WINDOWS_1252)
        }
        _ => None,
    }
}

pub(crate) fn decode_chm_text(bytes: &[u8], lcid: Option<u32>) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return UTF_8.decode_with_bom_removal(bytes).0.into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return UTF_16LE.decode_with_bom_removal(bytes).0.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return UTF_16BE.decode_with_bom_removal(bytes).0.into_owned();
    }

    if let Some(encoding) = extract_meta_charset(bytes) {
        return encoding.decode_with_bom_removal(bytes).0.into_owned();
    }

    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }

    if let Some(encoding) = lcid.and_then(encoding_for_lcid) {
        return encoding.decode_with_bom_removal(bytes).0.into_owned();
    }

    GB18030.decode_with_bom_removal(bytes).0.into_owned()
}

fn trim_nul(bytes: &[u8]) -> &[u8] {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    &bytes[..end]
}

fn clean_system_title(raw: &str) -> Option<String> {
    let mut text = raw.trim();
    if text
        .get(..6)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("Title="))
    {
        text = text[6..].trim();
    }
    if text.len() >= 2 && text.starts_with('"') && text.ends_with('"') {
        text = text[1..text.len() - 1].trim();
    }
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn parse_system_bytes(bytes: &[u8]) -> SystemMetadata {
    if bytes.len() < 4 {
        return SystemMetadata::default();
    }

    let mut hhc_raw: Option<&[u8]> = None;
    let mut home_raw: Option<&[u8]> = None;
    let mut title_raw: Option<&[u8]> = None;
    let mut lcid: Option<u32> = None;

    let mut offset = 4usize;
    while offset + 4 <= bytes.len() {
        let code = u16::from_le_bytes([bytes[offset], bytes[offset + 1]]);
        let len = u16::from_le_bytes([bytes[offset + 2], bytes[offset + 3]]) as usize;
        offset += 4;
        let Some(end) = offset.checked_add(len) else {
            break;
        };
        if end > bytes.len() {
            break;
        }
        let payload = &bytes[offset..end];
        offset = end;

        match code {
            0 => hhc_raw = Some(trim_nul(payload)),
            2 => home_raw = Some(trim_nul(payload)),
            3 => title_raw = Some(trim_nul(payload)),
            4 => {
                if payload.len() >= 4 {
                    let value =
                        u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
                    if value != 0 {
                        lcid = Some(value);
                    }
                }
            }
            _ => {}
        }
    }

    let decode_nonempty = |raw: &[u8]| -> Option<String> {
        let decoded = decode_chm_text(raw, lcid);
        let trimmed = decoded.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    };

    SystemMetadata {
        hhc_path: hhc_raw.and_then(decode_nonempty),
        home_path: home_raw.and_then(decode_nonempty),
        title: title_raw
            .map(|raw| decode_chm_text(raw, lcid))
            .and_then(|decoded| clean_system_title(&decoded)),
        lcid,
    }
}

fn resolve_entry<'a>(
    entries_by_key: &'a HashMap<String, SessionEntry>,
    raw_path: &str,
) -> Option<&'a SessionEntry> {
    let clean = strip_query_and_fragment(raw_path.trim());
    let key = lookup_key(clean);
    if key.is_empty() {
        return None;
    }
    entries_by_key.get(&key)
}

fn open_chm_from_path(
    file_path: &Path,
    archive_id: &str,
) -> Result<(Arc<ChmSession>, NativeChmOpenResult), String> {
    if archive_id.trim().is_empty() {
        return Err(invalid_data("缺少 CHM 会话 ID"));
    }
    let metadata = fs::metadata(file_path)
        .map_err(|error| invalid_data(format!("CHM 文件不可用：{error}")))?;
    if !metadata.is_file() {
        return Err(invalid_data("CHM 路径不是文件"));
    }
    if metadata.len() > MAX_CHM_FILE_BYTES {
        return Err(limit_exceeded("CHM 文件超过 512 MiB 上限"));
    }

    let mut chm = ChmFile::open(file_path).map_err(map_chm_error)?;
    let raw_entries = chm
        .entries(EntrySel::NORMAL | EntrySel::FILES)
        .map_err(map_chm_error)?;
    if raw_entries.len() > MAX_CHM_ENTRIES {
        return Err(limit_exceeded("CHM 条目数量超过上限"));
    }

    let system = match chm.find("/#SYSTEM") {
        Ok(entry) => {
            if entry.length > MAX_CHM_TEXT_ENTRY_BYTES {
                return Err(limit_exceeded("CHM 元数据条目超过 16 MiB 上限"));
            }
            parse_system_bytes(&chm.read(&entry).map_err(map_chm_error)?)
        }
        Err(ChmError::NotFound(_)) => SystemMetadata::default(),
        Err(error) => return Err(map_chm_error(error)),
    };

    let mut entries_by_key = HashMap::with_capacity(raw_entries.len());
    let mut html_entries = Vec::new();
    let mut image_entries = Vec::new();
    let mut css_entries = Vec::new();
    let mut hhc_candidates = Vec::new();

    for entry in raw_entries {
        let normalized_path = normalize_chm_path(&entry.path);
        if normalized_path.is_empty() {
            continue;
        }
        let key = normalized_path.to_lowercase();
        if entries_by_key.contains_key(&key) {
            continue;
        }
        let size = entry.length;
        if let Some(ext) = extension_lower(&normalized_path) {
            if is_html_ext(&ext) {
                html_entries.push(ChmHtmlEntry {
                    path: normalized_path.clone(),
                    size,
                });
            } else if is_image_ext(&ext) {
                image_entries.push(ChmImageEntry {
                    mime: mime_for_chm(&normalized_path).to_string(),
                    path: normalized_path.clone(),
                    size,
                });
            } else if ext == "css" {
                css_entries.push(normalized_path.clone());
            } else if ext == "hhc" {
                hhc_candidates.push(normalized_path.clone());
            }
        }
        entries_by_key.insert(
            key,
            SessionEntry {
                normalized_path,
                entry,
            },
        );
    }

    html_entries.sort_by(|left, right| natural_order(&left.path, &right.path));
    image_entries.sort_by(|left, right| natural_order(&left.path, &right.path));
    css_entries.sort_by(|left, right| natural_order(left, right));
    hhc_candidates.sort_by(|left, right| {
        left.contains('/')
            .cmp(&right.contains('/'))
            .then_with(|| natural_order(left, right))
    });

    let cover_path = image_entries
        .iter()
        .find(|img| !img.path.contains('/') && is_cover_basename(&img.path))
        .or_else(|| {
            image_entries
                .iter()
                .find(|img| is_cover_basename(&img.path))
        })
        .map(|img| img.path.clone());

    let home_path = system
        .home_path
        .as_deref()
        .and_then(|raw| resolve_entry(&entries_by_key, raw))
        .map(|entry| entry.normalized_path.clone());

    let hhc_entry = system
        .hhc_path
        .as_deref()
        .and_then(|raw| resolve_entry(&entries_by_key, raw))
        .or_else(|| {
            hhc_candidates
                .first()
                .and_then(|candidate| resolve_entry(&entries_by_key, candidate))
        })
        .cloned();

    let (hhc_path, hhc_text) = if let Some(hhc) = hhc_entry {
        if hhc.entry.length > MAX_CHM_TEXT_ENTRY_BYTES {
            return Err(limit_exceeded("CHM 目录文件超过 16 MiB 上限"));
        }
        let bytes = chm.read(&hhc.entry).map_err(map_chm_error)?;
        if bytes.len() as u64 > MAX_CHM_TEXT_ENTRY_BYTES {
            return Err(limit_exceeded("CHM 目录文件超过 16 MiB 上限"));
        }
        let text = decode_chm_text(&bytes, system.lcid);
        (Some(hhc.normalized_path), Some(text))
    } else {
        (None, None)
    };

    let lcid = system.lcid;
    let session = Arc::new(ChmSession {
        book_id: archive_id.to_string(),
        chm: Mutex::new(chm),
        entries_by_key,
        lcid,
        closed: AtomicBool::new(false),
    });

    let result = NativeChmOpenResult {
        archive_id: archive_id.to_string(),
        title: system.title,
        lcid,
        home_path,
        hhc_path,
        hhc_text,
        cover_path,
        html_entries,
        image_entries,
        css_entries,
    };

    Ok((session, result))
}

fn retire_session(session: Arc<ChmSession>) {
    session.closed.store(true, Ordering::Release);
    let _guard = session
        .chm
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
}

fn get_active_session(
    sessions: &Mutex<HashMap<String, Arc<ChmSession>>>,
    archive_id: &str,
) -> Result<Arc<ChmSession>, String> {
    let guard = sessions
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let session = guard
        .get(archive_id)
        .cloned()
        .ok_or_else(|| command_failed("CHM 会话已关闭"))?;
    if session.closed.load(Ordering::Acquire) {
        return Err(command_failed("CHM 会话已关闭"));
    }
    Ok(session)
}

fn read_text_batch_from_session(
    session: &ChmSession,
    paths: &[String],
) -> Result<ChmTextBatchResponse, String> {
    if paths.len() > MAX_CHM_TEXT_BATCH_PATHS {
        return Err(limit_exceeded("批量读取 CHM 文本条目过多"));
    }

    let mut chm = session
        .chm
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if session.closed.load(Ordering::Acquire) {
        return Err(command_failed("CHM 会话已关闭"));
    }

    let mut texts = Vec::new();
    let mut total_bytes = 0u64;

    for raw_path in paths {
        if total_bytes >= MAX_CHM_TEXT_BATCH_BYTES {
            break;
        }
        let Some(entry_meta) = resolve_entry(&session.entries_by_key, raw_path) else {
            continue;
        };
        if entry_meta.entry.length > MAX_CHM_TEXT_ENTRY_BYTES {
            return Err(limit_exceeded("CHM 文本条目超过 16 MiB 上限"));
        }
        if !texts.is_empty()
            && total_bytes.saturating_add(entry_meta.entry.length) > MAX_CHM_TEXT_BATCH_BYTES
        {
            break;
        }

        let bytes = chm.read(&entry_meta.entry).map_err(map_chm_error)?;
        let size = bytes.len();
        if size as u64 > MAX_CHM_TEXT_ENTRY_BYTES {
            return Err(limit_exceeded("CHM 文本条目超过 16 MiB 上限"));
        }
        if !texts.is_empty() && total_bytes.saturating_add(size as u64) > MAX_CHM_TEXT_BATCH_BYTES {
            break;
        }

        total_bytes = total_bytes.saturating_add(size as u64);
        let text = decode_chm_text(&bytes, session.lcid);
        let out_path = normalize_chm_path(raw_path);
        texts.push(ChmTextEntry {
            path: if out_path.is_empty() {
                entry_meta.normalized_path.clone()
            } else {
                out_path
            },
            text,
            size,
        });
    }

    Ok(ChmTextBatchResponse { texts, total_bytes })
}

fn read_binary_from_session(session: &ChmSession, path: &str) -> Result<ChmBinaryResponse, String> {
    let entry_meta = resolve_entry(&session.entries_by_key, path)
        .ok_or_else(|| invalid_data(format!("CHM 条目不存在：{path}")))?
        .clone();
    if entry_meta.entry.length > MAX_CHM_BINARY_ENTRY_BYTES {
        return Err(limit_exceeded("CHM 二进制条目超过 32 MiB 上限"));
    }

    let bytes = {
        let mut chm = session
            .chm
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if session.closed.load(Ordering::Acquire) {
            return Err(command_failed("CHM 会话已关闭"));
        }
        chm.read(&entry_meta.entry).map_err(map_chm_error)?
    };

    let size = bytes.len() as u64;
    if size > MAX_CHM_BINARY_ENTRY_BYTES {
        return Err(limit_exceeded("CHM 二进制条目超过 32 MiB 上限"));
    }

    Ok(ChmBinaryResponse {
        mime: mime_for_chm(&entry_meta.normalized_path).to_string(),
        path: entry_meta.normalized_path,
        size,
        bytes_base64: STANDARD.encode(&bytes),
    })
}

fn matches_book_id(archive_id: &str, session: &ChmSession, book_id: &str) -> bool {
    if book_id.is_empty() {
        return false;
    }
    session.book_id == book_id
        || archive_id == book_id
        || archive_id.strip_prefix(book_id).is_some_and(|rest| {
            rest.starts_with(':') || rest.starts_with('_') || rest.starts_with('-')
        })
}

#[tauri::command(async)]
pub async fn chm_open(
    app: AppHandle,
    state: State<'_, ChmArchiveState>,
    archive_id: String,
    path: String,
) -> Result<NativeChmOpenResult, String> {
    let file_path = resolve_chm_file(&app, &path)?;
    let sessions = Arc::clone(&state.sessions);
    tauri::async_runtime::spawn_blocking(move || {
        let (session, result) = open_chm_from_path(&file_path, &archive_id)?;
        let previous = sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(archive_id, session);
        if let Some(previous) = previous {
            retire_session(previous);
        }
        Ok(result)
    })
    .await
    .map_err(|error| command_failed(format!("打开 CHM 任务失败：{error}")))?
}

#[tauri::command(async)]
pub async fn chm_read_text_batch(
    state: State<'_, ChmArchiveState>,
    archive_id: String,
    paths: Vec<String>,
) -> Result<ChmTextBatchResponse, String> {
    let session = get_active_session(&state.sessions, &archive_id)?;
    tauri::async_runtime::spawn_blocking(move || read_text_batch_from_session(&session, &paths))
        .await
        .map_err(|error| command_failed(format!("读取 CHM 文本任务失败：{error}")))?
}

#[tauri::command(async)]
pub async fn chm_read_binary(
    state: State<'_, ChmArchiveState>,
    archive_id: String,
    path: String,
) -> Result<ChmBinaryResponse, String> {
    let session = get_active_session(&state.sessions, &archive_id)?;
    tauri::async_runtime::spawn_blocking(move || read_binary_from_session(&session, &path))
        .await
        .map_err(|error| command_failed(format!("读取 CHM 资源任务失败：{error}")))?
}

#[tauri::command(async)]
pub async fn chm_close(
    state: State<'_, ChmArchiveState>,
    archive_id: String,
) -> Result<(), String> {
    let sessions = Arc::clone(&state.sessions);
    tauri::async_runtime::spawn_blocking(move || {
        let removed = sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&archive_id);
        if let Some(session) = removed {
            retire_session(session);
        }
    })
    .await
    .map_err(|error| command_failed(format!("关闭 CHM 会话失败：{error}")))?;
    Ok(())
}

#[tauri::command(async)]
pub async fn chm_clear_book(
    state: State<'_, ChmArchiveState>,
    book_id: String,
) -> Result<(), String> {
    let sessions = Arc::clone(&state.sessions);
    tauri::async_runtime::spawn_blocking(move || {
        let removed = {
            let mut guard = sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let keys: Vec<String> = guard
                .iter()
                .filter(|(id, session)| matches_book_id(id, session, &book_id))
                .map(|(id, _)| id.clone())
                .collect();
            keys.into_iter()
                .filter_map(|key| guard.remove(&key))
                .collect::<Vec<_>>()
        };
        for session in removed {
            retire_session(session);
        }
    })
    .await
    .map_err(|error| command_failed(format!("清理 CHM 书籍会话失败：{error}")))?;
    Ok(())
}

#[tauri::command(async)]
pub async fn chm_clear_all(state: State<'_, ChmArchiveState>) -> Result<(), String> {
    let sessions = Arc::clone(&state.sessions);
    tauri::async_runtime::spawn_blocking(move || {
        let removed = {
            let mut guard = sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard
                .drain()
                .map(|(_, session)| session)
                .collect::<Vec<_>>()
        };
        for session in removed {
            retire_session(session);
        }
    })
    .await
    .map_err(|error| command_failed(format!("清理全部 CHM 会话失败：{error}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "homura-chm-test-{label}-{}-{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn temp_file(label: &str, bytes: &[u8]) -> PathBuf {
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let file = std::env::temp_dir().join(format!(
            "homura-chm-file-{label}-{}-{seq}.chm",
            std::process::id()
        ));
        fs::write(&file, bytes).unwrap();
        file
    }

    fn push_encint(out: &mut Vec<u8>, mut value: u64) {
        let mut buf = [0u8; 10];
        let mut idx = 0usize;
        loop {
            buf[idx] = (value & 0x7F) as u8;
            value >>= 7;
            if value == 0 {
                break;
            }
            idx += 1;
        }
        for i in (0..=idx).rev() {
            let byte = if i > 0 { buf[i] | 0x80 } else { buf[i] };
            out.push(byte);
        }
    }

    /// 构造一个仅含未压缩条目的最小合法 CHM 文件用于端到端测试。
    fn build_uncompressed_chm(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let itsf_len: usize = 0x60;
        let itsp_len: usize = 0x54;
        let block_len: usize = 0x1000;
        let dir_offset = itsf_len as u64;
        let dir_len = (itsp_len + block_len) as u64;
        let data_offset = dir_offset + dir_len;

        let mut data_section = Vec::new();
        let mut pmgl_entries = Vec::new();
        for &(path, payload) in entries {
            let start = data_section.len() as u64;
            data_section.extend_from_slice(payload);
            let path_bytes = path.as_bytes();
            push_encint(&mut pmgl_entries, path_bytes.len() as u64);
            pmgl_entries.extend_from_slice(path_bytes);
            push_encint(&mut pmgl_entries, 0); // space 0 = uncompressed
            push_encint(&mut pmgl_entries, start);
            push_encint(&mut pmgl_entries, payload.len() as u64);
        }

        let mut pmgl = vec![0u8; block_len];
        let free_space = (block_len - 0x14 - pmgl_entries.len()) as u32;
        pmgl[0..4].copy_from_slice(b"PMGL");
        pmgl[4..8].copy_from_slice(&free_space.to_le_bytes());
        pmgl[8..12].copy_from_slice(&0u32.to_le_bytes());
        pmgl[12..16].copy_from_slice(&(-1i32).to_le_bytes());
        pmgl[16..20].copy_from_slice(&(-1i32).to_le_bytes());
        pmgl[0x14..0x14 + pmgl_entries.len()].copy_from_slice(&pmgl_entries);

        let mut itsp = vec![0u8; itsp_len];
        itsp[0..4].copy_from_slice(b"ITSP");
        itsp[4..8].copy_from_slice(&1u32.to_le_bytes());
        itsp[8..12].copy_from_slice(&(itsp_len as u32).to_le_bytes());
        itsp[12..16].copy_from_slice(&10u32.to_le_bytes());
        itsp[16..20].copy_from_slice(&(block_len as u32).to_le_bytes());
        itsp[20..24].copy_from_slice(&2u32.to_le_bytes());
        itsp[24..28].copy_from_slice(&1u32.to_le_bytes());
        itsp[28..32].copy_from_slice(&(-1i32).to_le_bytes()); // index_root = -1
        itsp[32..36].copy_from_slice(&0i32.to_le_bytes()); // index_head = 0
        itsp[36..40].copy_from_slice(&(-1i32).to_le_bytes());
        itsp[40..44].copy_from_slice(&1u32.to_le_bytes());
        itsp[44..48].copy_from_slice(&0x0804u32.to_le_bytes());

        let mut itsf = vec![0u8; itsf_len];
        itsf[0..4].copy_from_slice(b"ITSF");
        itsf[4..8].copy_from_slice(&3u32.to_le_bytes());
        itsf[8..12].copy_from_slice(&(itsf_len as u32).to_le_bytes());
        itsf[0x48..0x50].copy_from_slice(&dir_offset.to_le_bytes());
        itsf[0x50..0x58].copy_from_slice(&dir_len.to_le_bytes());
        itsf[0x58..0x60].copy_from_slice(&data_offset.to_le_bytes());

        let mut out = Vec::with_capacity(itsf_len + itsp_len + block_len + data_section.len());
        out.extend_from_slice(&itsf);
        out.extend_from_slice(&itsp);
        out.extend_from_slice(&pmgl);
        out.extend_from_slice(&data_section);
        out
    }

    fn build_system_record(code: u16, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(4 + payload.len());
        out.extend_from_slice(&code.to_le_bytes());
        out.extend_from_slice(&(payload.len() as u16).to_le_bytes());
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn parses_system_records_and_cleans_title_after_reading_lcid() {
        let mut system = vec![3, 0, 0, 0];
        let (title_gbk, _, _) = GB18030.encode("Title=\"中文测试手册\"\0");
        system.extend_from_slice(&build_system_record(0, b"toc\\book.hhc\0"));
        system.extend_from_slice(&build_system_record(2, b"/html/index.html\0"));
        system.extend_from_slice(&build_system_record(3, &title_gbk));
        // code 4 在后面出现，仍需能正确用 0x0804 解码前面的 GBK 标题
        let mut lcid_payload = Vec::new();
        lcid_payload.extend_from_slice(&0x0804u32.to_le_bytes());
        lcid_payload.extend_from_slice(&[0u8; 24]);
        system.extend_from_slice(&build_system_record(4, &lcid_payload));

        let meta = parse_system_bytes(&system);
        assert_eq!(meta.hhc_path.as_deref(), Some("toc\\book.hhc"));
        assert_eq!(meta.home_path.as_deref(), Some("/html/index.html"));
        assert_eq!(meta.title.as_deref(), Some("中文测试手册"));
        assert_eq!(meta.lcid, Some(0x0804));

        assert_eq!(
            clean_system_title("Title=Plain Title"),
            Some("Plain Title".into())
        );
        assert_eq!(clean_system_title("\"Quoted\""), Some("Quoted".into()));
        assert_eq!(clean_system_title("Title=\"\""), None);
        assert_eq!(
            clean_system_title("A测试海标题"),
            Some("A测试海标题".into())
        );
    }

    #[test]
    fn decode_chm_text_follows_priority_and_handles_double_equals_meta() {
        // 1. BOM 优先级最高，即使内部写了错误的 meta charset
        let utf8_bom = b"\xEF\xBB\xBF<meta charset=gbk><p>\xE4\xBD\xA0\xE5\xA5\xBD</p>";
        assert_eq!(
            decode_chm_text(utf8_bom, Some(0x0409)),
            "<meta charset=gbk><p>你好</p>"
        );

        let mut utf16le = vec![0xFF, 0xFE];
        for unit in "你好".encode_utf16() {
            utf16le.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(decode_chm_text(&utf16le, Some(0x0804)), "你好");

        let mut utf16be = vec![0xFE, 0xFF];
        for unit in "世界".encode_utf16() {
            utf16be.extend_from_slice(&unit.to_be_bytes());
        }
        assert_eq!(decode_chm_text(&utf16be, Some(0x0804)), "世界");

        // 2. 前 4 KB 内 <meta ... charset=...> 含重复 == 容错
        let latin1 = b"<html><head><META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset==iso-8859-1\"></head><body>caf\xE9</body></html>";
        assert!(decode_chm_text(latin1, Some(0x0804)).contains("café"));

        let gbk_meta = b"<meta charset=\"gb2312\"><p>\xD6\xD0\xCE\xC4</p>";
        assert_eq!(
            decode_chm_text(gbk_meta, Some(0x0409)),
            "<meta charset=\"gb2312\"><p>中文</p>"
        );

        // 3. 严格 UTF-8 优先于 LCID
        let utf8_plain = "无声明 UTF-8 正文".as_bytes();
        assert_eq!(
            decode_chm_text(utf8_plain, Some(0x0411)),
            "无声明 UTF-8 正文"
        );

        // 4. LCID 映射：Big5 / Shift_JIS / EUC-KR / windows-1255 / windows-1252
        let (big5_bytes, _, _) = BIG5.encode("繁體中文");
        assert_eq!(decode_chm_text(&big5_bytes, Some(0x0404)), "繁體中文");

        let (sjis_bytes, _, _) = SHIFT_JIS.encode("日本語テスト");
        assert_eq!(decode_chm_text(&sjis_bytes, Some(0x0411)), "日本語テスト");

        let (euckr_bytes, _, _) = EUC_KR.encode("한국어");
        assert_eq!(decode_chm_text(&euckr_bytes, Some(0x0412)), "한국어");

        let (heb_bytes, _, _) = WINDOWS_1255.encode("שלום");
        assert_eq!(decode_chm_text(&heb_bytes, Some(0x040D)), "שלום");

        assert_eq!(decode_chm_text(b"na\xEFve", Some(0x0409)), "naïve");

        // 5. GB18030 兜底
        let (gb_bytes, _, _) = GB18030.encode("兜底编码𠀀");
        assert_eq!(decode_chm_text(&gb_bytes, None), "兜底编码𠀀");
    }

    #[test]
    fn normalizes_paths_and_blocks_directory_traversal() {
        assert_eq!(
            normalize_chm_path("/htmlhelp/About_Doc.html"),
            "htmlhelp/About_Doc.html"
        );
        assert_eq!(
            normalize_chm_path("\\images\\cover.jpg"),
            "images/cover.jpg"
        );
        assert_eq!(normalize_chm_path("./sub//page.htm"), "sub/page.htm");
        assert_eq!(
            lookup_key("/HTMLHelp\\About_Doc.HTML"),
            "htmlhelp/about_doc.html"
        );

        let data_root = temp_dir("path-check");
        let source_dir = data_root.join(SOURCE_ROOT).join("chm_1").join("source");
        fs::create_dir_all(&source_dir).unwrap();
        let inside = source_dir.join("book.chm");
        let outside = data_root.join("outside.chm");
        fs::write(&inside, b"inside").unwrap();
        fs::write(&outside, b"outside").unwrap();

        let rel = format!("{SOURCE_ROOT}/chm_1/source/book.chm");
        assert_eq!(
            resolve_chm_path_in_root(&data_root, &rel).unwrap(),
            inside.canonicalize().unwrap()
        );
        assert!(
            resolve_chm_path_in_root(&data_root, &format!("{SOURCE_ROOT}/../outside.chm"))
                .unwrap_err()
                .starts_with("NATIVE_SECURITY_LIMIT")
        );
        assert!(
            resolve_chm_path_in_root(&data_root, outside.to_str().unwrap())
                .unwrap_err()
                .starts_with("NATIVE_SECURITY_LIMIT")
        );

        let _ = fs::remove_dir_all(data_root);
    }

    #[test]
    fn rejects_corrupt_and_missing_chm_files() {
        let bad = temp_file("bad", b"not a chm archive");
        let err = open_chm_from_path(&bad, "chm_bad").unwrap_err();
        assert!(err.starts_with("NATIVE_INVALID_DATA"), "got: {err}");
        let _ = fs::remove_file(bad);

        let truncated = temp_file("trunc", b"ITSF\x03\x00\x00\x00");
        let err = open_chm_from_path(&truncated, "chm_trunc").unwrap_err();
        assert!(err.starts_with("NATIVE_INVALID_DATA"), "got: {err}");
        let _ = fs::remove_file(truncated);

        let missing = std::env::temp_dir().join("homura-nonexistent-chm-999999.chm");
        let err = open_chm_from_path(&missing, "chm_missing").unwrap_err();
        assert!(err.starts_with("NATIVE_INVALID_DATA"), "got: {err}");
    }

    #[test]
    fn opens_synthetic_chm_and_reads_entries_and_book_lifecycle() {
        let mut system = vec![3, 0, 0, 0];
        let (title_gbk, _, _) = GB18030.encode("Title=\"示例书籍\"\0");
        system.extend_from_slice(&build_system_record(0, b"/toc.hhc\0"));
        system.extend_from_slice(&build_system_record(2, b"/chapters/ch2.html\0"));
        system.extend_from_slice(&build_system_record(3, &title_gbk));
        system.extend_from_slice(&build_system_record(4, &0x0804u32.to_le_bytes()));

        let (ch1_gbk, _, _) = GB18030.encode("<html><body>第一章</body></html>");
        let ch2_latin1 = b"<meta charset==iso-8859-1><p>r\xE9sum\xE9</p>";
        let hhc = b"<ul><li><object type=\"text/sitemap\"><param name=\"Name\" value=\"Ch1\"></object></ul>";
        let css = b"body { color: #111; }";
        let cover_bytes = b"\xFF\xD8\xFF\xE0fakejpeg";
        let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
        let hhk_bytes = b"<ul><li>index</li></ul>";

        let chm_bytes = build_uncompressed_chm(&[
            ("/#SYSTEM", &system),
            ("/toc.hhc", hhc),
            ("/index.hhk", hhk_bytes),
            ("/chapters/ch10.html", b"<p>ch10</p>"),
            ("/chapters/ch2.html", ch2_latin1),
            ("/chapters/ch1.HTML", &ch1_gbk),
            ("/styles/main.css", css),
            ("/images/Cover.JPG", cover_bytes),
            ("/images/icon.svg", svg_bytes),
        ]);

        let file = temp_file("synthetic", &chm_bytes);
        let (session, open_res) = open_chm_from_path(&file, "chm_book1").unwrap();

        assert_eq!(open_res.archive_id, "chm_book1");
        assert_eq!(open_res.title.as_deref(), Some("示例书籍"));
        assert_eq!(open_res.lcid, Some(0x0804));
        assert_eq!(open_res.home_path.as_deref(), Some("chapters/ch2.html"));
        assert_eq!(open_res.hhc_path.as_deref(), Some("toc.hhc"));
        assert!(open_res.hhc_text.as_deref().unwrap().contains("Ch1"));
        assert_eq!(open_res.cover_path.as_deref(), Some("images/Cover.JPG"));
        assert_eq!(open_res.css_entries, vec!["styles/main.css".to_string()]);

        let html_paths: Vec<&str> = open_res
            .html_entries
            .iter()
            .map(|e| e.path.as_str())
            .collect();
        assert_eq!(
            html_paths,
            vec![
                "chapters/ch1.HTML",
                "chapters/ch2.html",
                "chapters/ch10.html",
            ]
        );
        for p in &html_paths {
            assert!(!p.starts_with('/'));
        }

        assert_eq!(open_res.image_entries.len(), 2);
        let svg_entry = open_res
            .image_entries
            .iter()
            .find(|e| e.path == "images/icon.svg")
            .unwrap();
        assert_eq!(svg_entry.mime, "image/svg+xml");

        // 大小写不敏感 + 带或不带前导斜杠批量读取
        let batch = read_text_batch_from_session(
            &session,
            &[
                "/chapters/CH1.html".to_string(),
                "chapters/ch2.html".to_string(),
            ],
        )
        .unwrap();
        assert_eq!(batch.texts.len(), 2);
        assert_eq!(batch.texts[0].path, "chapters/CH1.html");
        assert!(batch.texts[0].text.contains("第一章"));
        assert!(batch.texts[1].text.contains("résumé"));

        let bin = read_binary_from_session(&session, "images/cover.jpg").unwrap();
        assert_eq!(bin.path, "images/Cover.JPG");
        assert_eq!(bin.mime, "image/jpeg");
        assert_eq!(bin.size, cover_bytes.len() as u64);
        assert_eq!(STANDARD.decode(bin.bytes_base64).unwrap(), cover_bytes);

        assert!(matches_book_id("chm_book1", &session, "chm_book1"));
        assert!(matches_book_id("chm_book1:2", &session, "chm_book1"));
        let other_session = ChmSession {
            book_id: "chm_book10".to_string(),
            chm: Mutex::new(ChmFile::open(&file).unwrap()),
            entries_by_key: HashMap::new(),
            lcid: None,
            closed: AtomicBool::new(false),
        };
        assert!(!matches_book_id("chm_book10", &other_session, "chm_book1"));

        let _ = fs::remove_file(file);
    }

    #[test]
    #[ignore = "需要通过 HOMURA_CHM_SAMPLES 指定本机样本目录"]
    fn verify_real_samples() {
        let root =
            PathBuf::from(std::env::var_os("HOMURA_CHM_SAMPLES").expect("缺少 CHM 样本目录"));
        assert!(root.is_dir(), "样本目录不存在：{}", root.display());

        fn collect_chm(dir: &Path, out: &mut Vec<PathBuf>) {
            for entry in fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                let path = entry.path();
                if path.is_dir() {
                    collect_chm(&path, out);
                } else if path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("chm"))
                {
                    out.push(path);
                }
            }
        }

        let mut samples = Vec::new();
        collect_chm(&root, &mut samples);
        samples.sort();
        assert!(!samples.is_empty(), "未找到任何 .chm 样本文件");

        for (index, sample) in samples.iter().enumerate() {
            let archive_id = format!("sample_{index}");
            let (session, open_res) = open_chm_from_path(sample, &archive_id)
                .unwrap_or_else(|err| panic!("打开样本失败 {}: {err}", sample.display()));

            if let Some(ref home) = open_res.home_path {
                assert!(!home.starts_with('/'));
            }
            if let Some(ref hhc) = open_res.hhc_path {
                assert!(!hhc.starts_with('/'));
            }
            if let Some(ref cover) = open_res.cover_path {
                assert!(!cover.starts_with('/'));
            }
            for entry in &open_res.html_entries {
                assert!(!entry.path.starts_with('/'));
                assert!(!entry.path.contains('\\'));
            }
            for entry in &open_res.image_entries {
                assert!(!entry.path.starts_with('/'));
                assert!(!entry.path.contains('\\'));
            }

            let sample_paths: Vec<String> = open_res
                .html_entries
                .iter()
                .take(32)
                .map(|e| e.path.clone())
                .collect();
            if !sample_paths.is_empty() {
                let batch = read_text_batch_from_session(&session, &sample_paths)
                    .unwrap_or_else(|err| panic!("读取文本失败 {}: {err}", sample.display()));
                assert!(!batch.texts.is_empty());
            }
            if let Some(first_img) = open_res.image_entries.first() {
                let bin = read_binary_from_session(&session, &first_img.path)
                    .unwrap_or_else(|err| panic!("读取图片失败 {}: {err}", sample.display()));
                assert_eq!(bin.size, first_img.size);
            }
        }
    }
}
