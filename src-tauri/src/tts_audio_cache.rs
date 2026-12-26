/* ============================================================================
HOMURA · TTS 双层持久化音频缓存与无损章节拼接导出
----------------------------------------------------------------------------
- 存放于 `<AppData>/homura-tts-cache/`：
  - `index.json`：轻量索引（原子 tmp + rename 写入），记录每块音频的元数据、
    最近访问时间与受保护有声书列表（`pinned_books`）；
  - `blobs/<bookHash>/<keyHash>.<wav|mp3|ogg>`：原始音频字节，绝不把外部
    book_id 或 cache_key 直接拼接为文件系统路径；
- 淘汰策略：仅对未标记 `pinned` 的普通临时缓存执行 LRU 自动淘汰；
  已启动「制作有声书」的书籍受永久保护，绝不按容量或时间自动清理；
- 章节导出：纯 Rust 无损拼接 WAV（跨段补 160ms 静音）与 MP3（剥离 ID3 标签），
  保存路径严格通过桌面端系统原生对话框选择，绝不接受前端任意路径。
========================================================================== */

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};

const CACHE_DIR_NAME: &str = "homura-tts-cache";
const INDEX_FILE_NAME: &str = "index.json";
const BLOBS_DIR_NAME: &str = "blobs";
const INDEX_VERSION: u32 = 1;
const MAX_SINGLE_BLOB_BYTES: usize = 25 * 1024 * 1024;
const ACCESS_TOUCH_INTERVAL_MS: u64 = 60_000;
const PARAGRAPH_PAUSE_MS: u32 = 160;

#[derive(Default)]
pub struct TtsAudioCacheState {
    lock: std::sync::Arc<Mutex<()>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheEntry {
    key_hash: String,
    book_id: String,
    book_hash: String,
    book_title: String,
    chapter_index: u32,
    chunk_id: String,
    content_type: String,
    ext: String,
    size_bytes: u64,
    created_at: u64,
    last_access_at: u64,
    #[serde(default)]
    cache_key: Option<String>,
    #[serde(default)]
    text_hash: Option<String>,
    #[serde(default)]
    built_rate: Option<f32>,
    #[serde(default)]
    provider_type: Option<String>,
    #[serde(default)]
    provider_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinnedBookMeta {
    book_id: String,
    book_title: String,
    pinned_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheIndex {
    version: u32,
    entries: HashMap<String, CacheEntry>,
    pinned_books: HashMap<String, PinnedBookMeta>,
}

impl Default for CacheIndex {
    fn default() -> Self {
        Self {
            version: INDEX_VERSION,
            entries: HashMap::new(),
            pinned_books: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCacheAudioPayload {
    pub audio_base64: String,
    pub content_type: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCachePutArgs {
    pub cache_key: String,
    pub book_id: String,
    pub book_title: String,
    pub chapter_index: u32,
    pub chunk_id: String,
    pub audio_base64: String,
    pub content_type: String,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub max_temp_bytes: Option<u64>,
    #[serde(default)]
    pub text_hash: Option<String>,
    #[serde(default)]
    pub built_rate: Option<f32>,
    #[serde(default)]
    pub provider_type: Option<String>,
    #[serde(default)]
    pub provider_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCacheBookEntryInfo {
    pub key_hash: String,
    pub cache_key: Option<String>,
    pub chapter_index: u32,
    pub chunk_id: String,
    pub text_hash: Option<String>,
    pub built_rate: Option<f32>,
    pub provider_type: Option<String>,
    pub provider_id: Option<String>,
    pub content_type: String,
    pub size_bytes: u64,
    pub created_at: u64,
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCacheBookStat {
    pub book_id: String,
    pub book_title: String,
    pub pinned: bool,
    pub size_bytes: u64,
    pub entry_count: u64,
    pub chapters: Vec<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCacheStats {
    pub total_bytes: u64,
    pub temp_bytes: u64,
    pub pinned_bytes: u64,
    pub total_entries: u64,
    pub temp_entries: u64,
    pub pinned_entries: u64,
    pub books: Vec<TtsCacheBookStat>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCacheExportItem {
    pub cache_key: String,
    #[serde(default)]
    pub key_hash: Option<String>,
    #[serde(default)]
    pub pause_before: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCacheExportChapterArgs {
    #[serde(default)]
    #[allow(dead_code)]
    pub book_title: String,
    pub chapter_title: String,
    pub chapter_index: u32,
    pub items: Vec<TtsCacheExportItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCacheExportResult {
    pub file_name: String,
    pub size_bytes: u64,
    pub ext: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCacheExportBatchArgs {
    pub book_title: String,
    pub chapters: Vec<TtsCacheExportChapterArgs>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCacheBatchExportResult {
    pub exported_count: u32,
    pub total_bytes: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sha256_hex(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = Sha256::digest(input.as_bytes());
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn book_hash_of(book_id: &str) -> String {
    sha256_hex(book_id)[..24].to_string()
}

fn ext_for_content_type(content_type: &str) -> &'static str {
    let lower = content_type.to_ascii_lowercase();
    if lower.contains("wav") || lower.contains("pcm") {
        "wav"
    } else if lower.contains("ogg") || lower.contains("opus") {
        "ogg"
    } else if lower.contains("flac") {
        "flac"
    } else if lower.contains("m4a") || lower.contains("mp4") || lower.contains("aac") {
        "m4a"
    } else {
        "mp3"
    }
}

fn cache_root(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|_| "AppData 目录不可用".to_string())?;
    Ok(base.join(CACHE_DIR_NAME))
}

fn index_path(root: &Path) -> PathBuf {
    root.join(INDEX_FILE_NAME)
}

fn blob_path(root: &Path, book_hash: &str, key_hash: &str, ext: &str) -> PathBuf {
    root.join(BLOBS_DIR_NAME)
        .join(book_hash)
        .join(format!("{key_hash}.{ext}"))
}

fn load_index(root: &Path) -> CacheIndex {
    let path = index_path(root);
    let Ok(bytes) = std::fs::read(&path) else {
        return CacheIndex::default();
    };
    serde_json::from_slice::<CacheIndex>(&bytes).unwrap_or_default()
}

fn replace_file_atomically(tmp: &Path, target: &Path) -> Result<(), std::io::Error> {
    match std::fs::rename(tmp, target) {
        Ok(()) => Ok(()),
        Err(err) if target.exists() && matches!(err.kind(), std::io::ErrorKind::AlreadyExists | std::io::ErrorKind::PermissionDenied) => {
            let _ = std::fs::remove_file(target);
            std::fs::rename(tmp, target)
        }
        Err(err) => Err(err),
    }
}

fn save_index(root: &Path, index: &CacheIndex) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|_| "创建音频缓存目录失败".to_string())?;
    let target = index_path(root);
    let tmp = root.join(format!("{INDEX_FILE_NAME}.tmp.{}", std::process::id()));
    let data = serde_json::to_vec(index).map_err(|_| "序列化音频缓存索引失败".to_string())?;
    std::fs::write(&tmp, &data).map_err(|_| "写入音频缓存索引失败".to_string())?;
    replace_file_atomically(&tmp, &target).map_err(|_| {
        let _ = std::fs::remove_file(&tmp);
        "提交音频缓存索引失败".to_string()
    })?;
    Ok(())
}

fn remove_blob_file(root: &Path, entry: &CacheEntry) {
    let path = blob_path(root, &entry.book_hash, &entry.key_hash, &entry.ext);
    let _ = std::fs::remove_file(&path);
}

fn cleanup_empty_book_dir(root: &Path, book_hash: &str) {
    let dir = root.join(BLOBS_DIR_NAME).join(book_hash);
    if let Ok(mut iter) = std::fs::read_dir(&dir) {
        if iter.next().is_none() {
            let _ = std::fs::remove_dir(&dir);
        }
    }
}

fn compute_stats(index: &CacheIndex) -> TtsCacheStats {
    let mut total_bytes = 0u64;
    let mut temp_bytes = 0u64;
    let mut pinned_bytes = 0u64;
    let mut total_entries = 0u64;
    let mut temp_entries = 0u64;
    let mut pinned_entries = 0u64;

    let mut by_book: HashMap<String, (String, bool, u64, u64, BTreeSet<u32>)> = HashMap::new();
    for entry in index.entries.values() {
        let is_pinned = index.pinned_books.contains_key(&entry.book_id);
        total_bytes = total_bytes.saturating_add(entry.size_bytes);
        total_entries += 1;
        if is_pinned {
            pinned_bytes = pinned_bytes.saturating_add(entry.size_bytes);
            pinned_entries += 1;
        } else {
            temp_bytes = temp_bytes.saturating_add(entry.size_bytes);
            temp_entries += 1;
        }
        let rec = by_book.entry(entry.book_id.clone()).or_insert_with(|| {
            let title = index
                .pinned_books
                .get(&entry.book_id)
                .map(|m| m.book_title.clone())
                .filter(|t| !t.is_empty())
                .unwrap_or_else(|| entry.book_title.clone());
            (title, is_pinned, 0, 0, BTreeSet::new())
        });
        if rec.0.is_empty() && !entry.book_title.is_empty() {
            rec.0 = entry.book_title.clone();
        }
        rec.2 = rec.2.saturating_add(entry.size_bytes);
        rec.3 += 1;
        rec.4.insert(entry.chapter_index);
    }

    let mut books: Vec<TtsCacheBookStat> = by_book
        .into_iter()
        .map(|(book_id, (book_title, pinned, size_bytes, entry_count, chapters))| {
            TtsCacheBookStat {
                book_id,
                book_title,
                pinned,
                size_bytes,
                entry_count,
                chapters: chapters.into_iter().collect(),
            }
        })
        .collect();
    books.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| b.size_bytes.cmp(&a.size_bytes))
            .then_with(|| a.book_title.cmp(&b.book_title))
    });

    TtsCacheStats {
        total_bytes,
        temp_bytes,
        pinned_bytes,
        total_entries,
        temp_entries,
        pinned_entries,
        books,
    }
}

/// 仅对未标记 `pinned` 的普通临时缓存执行 LRU 淘汰；受保护有声书绝不自动删除。
fn evict_unpinned_to_limit(
    root: &Path,
    index: &mut CacheIndex,
    max_temp_bytes: u64,
    keep_key_hash: Option<&str>,
) -> bool {
    if max_temp_bytes == 0 {
        return false;
    }
    let mut unpinned_bytes = 0u64;
    let mut candidates: Vec<(String, u64, u64)> = Vec::new();
    for (hash, entry) in &index.entries {
        if index.pinned_books.contains_key(&entry.book_id) {
            continue;
        }
        unpinned_bytes = unpinned_bytes.saturating_add(entry.size_bytes);
        if keep_key_hash != Some(hash.as_str()) {
            candidates.push((hash.clone(), entry.last_access_at, entry.size_bytes));
        }
    }
    if unpinned_bytes <= max_temp_bytes {
        return false;
    }
    candidates.sort_by_key(|item| item.1);
    let mut touched_books = BTreeSet::new();
    let mut changed = false;
    for (hash, _, size) in candidates {
        if unpinned_bytes <= max_temp_bytes {
            break;
        }
        if let Some(removed) = index.entries.remove(&hash) {
            remove_blob_file(root, &removed);
            touched_books.insert(removed.book_hash);
            unpinned_bytes = unpinned_bytes.saturating_sub(size);
            changed = true;
        }
    }
    for bh in touched_books {
        cleanup_empty_book_dir(root, &bh);
    }
    changed
}

fn clear_entries_internal(
    root: &Path,
    index: &mut CacheIndex,
    mode: &str,
    book_id: Option<&str>,
) -> Result<(), String> {
    match mode {
        "temp" => {
            let remove_keys: Vec<String> = index
                .entries
                .iter()
                .filter(|(_, e)| !index.pinned_books.contains_key(&e.book_id))
                .map(|(k, _)| k.clone())
                .collect();
            let mut touched = BTreeSet::new();
            for key in remove_keys {
                if let Some(removed) = index.entries.remove(&key) {
                    remove_blob_file(root, &removed);
                    touched.insert(removed.book_hash);
                }
            }
            for bh in touched {
                cleanup_empty_book_dir(root, &bh);
            }
            Ok(())
        }
        "book" => {
            let target = book_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "缺少待清理的书籍标识".to_string())?;
            index.pinned_books.remove(target);
            let remove_keys: Vec<String> = index
                .entries
                .iter()
                .filter(|(_, e)| e.book_id == target)
                .map(|(k, _)| k.clone())
                .collect();
            let mut touched = BTreeSet::new();
            for key in remove_keys {
                if let Some(removed) = index.entries.remove(&key) {
                    remove_blob_file(root, &removed);
                    touched.insert(removed.book_hash);
                }
            }
            for bh in touched {
                cleanup_empty_book_dir(root, &bh);
            }
            Ok(())
        }
        "all" => {
            index.entries.clear();
            index.pinned_books.clear();
            let blobs_dir = root.join(BLOBS_DIR_NAME);
            if blobs_dir.exists() {
                let _ = std::fs::remove_dir_all(&blobs_dir);
            }
            Ok(())
        }
        _ => Err(format!("不支持的清理模式：{mode}")),
    }
}

struct ParsedWav<'a> {
    audio_format: u16,
    channels: u16,
    sample_rate: u32,
    bits_per_sample: u16,
    pcm: &'a [u8],
}

fn parse_wav_pcm(bytes: &[u8]) -> Result<ParsedWav<'_>, String> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("音频块不是有效的 WAV 文件".into());
    }
    let mut pos = 12usize;
    let mut fmt_info: Option<(u16, u16, u32, u16)> = None;
    let mut pcm_data: Option<&[u8]> = None;

    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        pos += 8;
        let end = pos.saturating_add(size).min(bytes.len());
        if id == b"fmt " && end - pos >= 16 {
            let audio_format = u16::from_le_bytes([bytes[pos], bytes[pos + 1]]);
            let channels = u16::from_le_bytes([bytes[pos + 2], bytes[pos + 3]]);
            let sample_rate = u32::from_le_bytes([
                bytes[pos + 4],
                bytes[pos + 5],
                bytes[pos + 6],
                bytes[pos + 7],
            ]);
            let bits_per_sample = u16::from_le_bytes([bytes[pos + 14], bytes[pos + 15]]);
            fmt_info = Some((audio_format, channels, sample_rate, bits_per_sample));
        } else if id == b"data" {
            pcm_data = Some(&bytes[pos..end]);
            if fmt_info.is_some() {
                break;
            }
        }
        pos = end.saturating_add(size % 2);
    }

    let (audio_format, channels, sample_rate, bits_per_sample) =
        fmt_info.ok_or_else(|| "WAV 音频块缺少 fmt 头信息".to_string())?;
    let pcm = pcm_data.ok_or_else(|| "WAV 音频块缺少 data 采样区".to_string())?;
    if audio_format != 1
        || channels == 0
        || sample_rate == 0
        || bits_per_sample < 8
        || bits_per_sample % 8 != 0
    {
        return Err("仅支持无损 PCM WAV 章节拼接".into());
    }
    Ok(ParsedWav {
        audio_format,
        channels,
        sample_rate,
        bits_per_sample,
        pcm,
    })
}

/// 无损拼接同参数 PCM WAV 音频块，并在跨段处插入 160ms 静音停顿。
pub(crate) fn stitch_wav_chunks(chunks: &[(&[u8], bool)]) -> Result<Vec<u8>, String> {
    if chunks.is_empty() {
        return Err("没有可导出的音频块".into());
    }
    let first = parse_wav_pcm(chunks[0].0)?;
    let block_align = first
        .channels
        .checked_mul(first.bits_per_sample / 8)
        .ok_or_else(|| "WAV 声道与位深参数溢出".to_string())?;
    let pause_frames = (first.sample_rate as u64 * PARAGRAPH_PAUSE_MS as u64) / 1000;
    let pause_bytes = usize::try_from(pause_frames.saturating_mul(block_align as u64))
        .map_err(|_| "导出章节 WAV 静音长度溢出".to_string())?;

    let mut total_pcm = first.pcm.len();
    let mut parsed_rest = Vec::with_capacity(chunks.len().saturating_sub(1));
    for (bytes, pause_before) in &chunks[1..] {
        let p = parse_wav_pcm(bytes)?;
        if p.audio_format != first.audio_format
            || p.channels != first.channels
            || p.sample_rate != first.sample_rate
            || p.bits_per_sample != first.bits_per_sample
        {
            return Err("章节内包含不同采样率或声道的音频块，无法无损拼接".into());
        }
        if *pause_before {
            total_pcm = total_pcm.saturating_add(pause_bytes);
        }
        total_pcm = total_pcm.saturating_add(p.pcm.len());
        parsed_rest.push((p.pcm, *pause_before));
    }

    let data_bytes = u32::try_from(total_pcm).map_err(|_| "导出章节 WAV 超出 4 GB 格式上限".to_string())?;
    let riff_size = data_bytes
        .checked_add(36)
        .ok_or_else(|| "导出章节 WAV 超出 4 GB 格式上限".to_string())?;
    let byte_rate = first
        .sample_rate
        .checked_mul(block_align as u32)
        .ok_or_else(|| "WAV 字节率参数溢出".to_string())?;
    let mut out = Vec::with_capacity(44 + total_pcm);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&first.channels.to_le_bytes());
    out.extend_from_slice(&first.sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&first.bits_per_sample.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    out.extend_from_slice(first.pcm);
    for (pcm, pause_before) in parsed_rest {
        if pause_before && pause_bytes > 0 {
            out.resize(out.len() + pause_bytes, 0);
        }
        out.extend_from_slice(pcm);
    }
    Ok(out)
}

/// 剥离 MP3 首部 ID3v2 标签与尾部 ID3v1 标签，便于直接串联 MPEG 帧。
pub(crate) fn strip_mp3_tags(bytes: &[u8]) -> &[u8] {
    let mut start = 0usize;
    if bytes.len() >= 10 && &bytes[0..3] == b"ID3" {
        let size = ((bytes[6] as usize & 0x7f) << 21)
            | ((bytes[7] as usize & 0x7f) << 14)
            | ((bytes[8] as usize & 0x7f) << 7)
            | (bytes[9] as usize & 0x7f);
        let footer = if (bytes[5] & 0x10) != 0 { 10 } else { 0 };
        let skip = 10usize.saturating_add(size).saturating_add(footer);
        if skip < bytes.len() {
            start = skip;
        }
    }
    let mut end = bytes.len();
    if end >= start + 128 && &bytes[end - 128..end - 125] == b"TAG" {
        end -= 128;
    }
    &bytes[start..end]
}

fn is_mp3_chunk(bytes: &[u8], content_type: &str) -> bool {
    let ct = content_type.to_ascii_lowercase();
    ct.contains("mpeg")
        || ct.contains("mp3")
        || bytes.starts_with(b"ID3")
        || (bytes.len() >= 2 && bytes[0] == 0xff && (bytes[1] & 0xe0) == 0xe0)
}

pub(crate) fn stitch_chapter_audio(chunks: &[(&[u8], &str, bool)]) -> Result<(Vec<u8>, &'static str), String> {
    if chunks.is_empty() {
        return Err("没有可导出的音频块".into());
    }
    let (first_bytes, first_ct, _) = chunks[0];
    let is_wav = first_ct.to_ascii_lowercase().contains("wav")
        || (first_bytes.len() >= 12 && &first_bytes[0..4] == b"RIFF" && &first_bytes[8..12] == b"WAVE");
    if is_wav {
        let wav_items: Vec<(&[u8], bool)> = chunks.iter().map(|(b, _, p)| (*b, *p)).collect();
        return Ok((stitch_wav_chunks(&wav_items)?, "wav"));
    }
    if is_mp3_chunk(first_bytes, first_ct) {
        let mut out = Vec::new();
        for (bytes, ct, _) in chunks {
            let chunk_is_wav = ct.to_ascii_lowercase().contains("wav")
                || (bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE");
            if chunk_is_wav || !is_mp3_chunk(bytes, ct) {
                return Err("章节内包含不同格式的音频块，无法无损拼接".into());
            }
            out.extend_from_slice(strip_mp3_tags(bytes));
        }
        return Ok((out, "mp3"));
    }
    Err("当前音频格式暂不支持无损章节拼接导出".into())
}

pub(crate) fn sanitize_export_filename(raw: &str) -> String {
    let mut cleaned: String = raw
        .chars()
        .map(|ch| {
            if ch.is_control()
                || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '_'
            } else {
                ch
            }
        })
        .collect();
    cleaned = cleaned.trim().trim_matches('.').to_string();
    if cleaned.chars().count() > 80 {
        cleaned = cleaned.chars().take(80).collect();
    }
    if cleaned.is_empty() {
        "chapter".to_string()
    } else {
        cleaned
    }
}

fn is_valid_key_hash(key_hash: &str) -> bool {
    key_hash.len() == 64
        && key_hash
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn list_book_entries_internal(root: &Path, index: &CacheIndex, book_id: &str) -> Vec<TtsCacheBookEntryInfo> {
    let pinned = index.pinned_books.contains_key(book_id);
    let mut list: Vec<TtsCacheBookEntryInfo> = index
        .entries
        .values()
        .filter(|entry| {
            entry.book_id == book_id
                && blob_path(root, &entry.book_hash, &entry.key_hash, &entry.ext).is_file()
        })
        .map(|entry| TtsCacheBookEntryInfo {
            key_hash: entry.key_hash.clone(),
            cache_key: entry.cache_key.clone(),
            chapter_index: entry.chapter_index,
            chunk_id: entry.chunk_id.clone(),
            text_hash: entry.text_hash.clone(),
            built_rate: entry.built_rate,
            provider_type: entry.provider_type.clone(),
            provider_id: entry.provider_id.clone(),
            content_type: entry.content_type.clone(),
            size_bytes: entry.size_bytes,
            created_at: entry.created_at,
            pinned,
        })
        .collect();
    list.sort_by(|a, b| {
        a.chapter_index
            .cmp(&b.chapter_index)
            .then_with(|| b.created_at.cmp(&a.created_at))
    });
    list
}

fn get_audio_by_hash_internal(
    root: &Path,
    index: &mut CacheIndex,
    key_hash: &str,
) -> Result<Option<TtsCacheAudioPayload>, String> {
    if !is_valid_key_hash(key_hash) {
        return Ok(None);
    }
    let Some(entry) = index.entries.get(key_hash).cloned() else {
        return Ok(None);
    };
    let path = blob_path(root, &entry.book_hash, &entry.key_hash, &entry.ext);
    let Ok(bytes) = std::fs::read(&path) else {
        index.entries.remove(key_hash);
        let _ = save_index(root, index);
        return Ok(None);
    };
    let now = now_ms();
    if now.saturating_sub(entry.last_access_at) > ACCESS_TOUCH_INTERVAL_MS {
        if let Some(mut_entry) = index.entries.get_mut(key_hash) {
            mut_entry.last_access_at = now;
            let _ = save_index(root, index);
        }
    }
    Ok(Some(TtsCacheAudioPayload {
        audio_base64: STANDARD.encode(&bytes),
        content_type: entry.content_type,
        size_bytes: bytes.len() as u64,
    }))
}

#[cfg(desktop)]
fn build_chapter_export_bytes(
    root: &Path,
    index: &CacheIndex,
    args: &TtsCacheExportChapterArgs,
) -> Result<(Vec<u8>, &'static str), String> {
    if args.items.is_empty() {
        return Err("章节不包含可导出的音频块".into());
    }
    let mut loaded: Vec<(Vec<u8>, String, bool)> = Vec::with_capacity(args.items.len());
    for item in &args.items {
        let hash = match item.key_hash.as_deref() {
            Some(kh) if is_valid_key_hash(kh) => kh.to_string(),
            _ => sha256_hex(&item.cache_key),
        };
        let entry = index
            .entries
            .get(&hash)
            .ok_or_else(|| "章节尚未完全缓存，请先完成有声书制作".to_string())?;
        let path = blob_path(root, &entry.book_hash, &entry.key_hash, &entry.ext);
        let bytes = std::fs::read(&path)
            .map_err(|_| "读取缓存音频文件失败，请重新制作该章节".to_string())?;
        loaded.push((bytes, entry.content_type.clone(), item.pause_before));
    }
    let refs: Vec<(&[u8], &str, bool)> = loaded
        .iter()
        .map(|(b, ct, p)| (b.as_slice(), ct.as_str(), *p))
        .collect();
    stitch_chapter_audio(&refs)
}

#[tauri::command]
pub async fn tts_cache_get(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
    cache_key: String,
) -> Result<Option<TtsCacheAudioPayload>, String> {
    if cache_key.trim().is_empty() {
        return Ok(None);
    }
    let root = cache_root(&app)?;
    let key_hash = sha256_hex(&cache_key);
    let lock = std::sync::Arc::clone(&state.lock);
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<TtsCacheAudioPayload>, String> {
        let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
        let mut index = load_index(&root);
        get_audio_by_hash_internal(&root, &mut index, &key_hash)
    })
    .await
    .map_err(|_| "读取音频缓存任务异常中止".to_string())?
}

#[tauri::command]
pub async fn tts_cache_get_by_hash(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
    key_hash: String,
) -> Result<Option<TtsCacheAudioPayload>, String> {
    let trimmed = key_hash.trim().to_string();
    if !is_valid_key_hash(&trimmed) {
        return Ok(None);
    }
    let root = cache_root(&app)?;
    let lock = std::sync::Arc::clone(&state.lock);
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<TtsCacheAudioPayload>, String> {
        let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
        let mut index = load_index(&root);
        get_audio_by_hash_internal(&root, &mut index, &trimmed)
    })
    .await
    .map_err(|_| "读取音频缓存任务异常中止".to_string())?
}

#[tauri::command]
pub async fn tts_cache_list_book_entries(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
    book_id: String,
) -> Result<Vec<TtsCacheBookEntryInfo>, String> {
    let trimmed = book_id.trim().to_string();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let root = cache_root(&app)?;
    let lock = std::sync::Arc::clone(&state.lock);
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<TtsCacheBookEntryInfo>, String> {
        let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
        let index = load_index(&root);
        Ok(list_book_entries_internal(&root, &index, &trimmed))
    })
    .await
    .map_err(|_| "读取书籍音频缓存清单失败".to_string())?
}

#[tauri::command]
pub async fn tts_cache_put(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
    args: TtsCachePutArgs,
) -> Result<TtsCacheStats, String> {
    if args.cache_key.trim().is_empty() || args.book_id.trim().is_empty() {
        return Err("缓存键或书籍标识为空".into());
    }
    let bytes = STANDARD
        .decode(args.audio_base64.trim())
        .map_err(|_| "缓存音频 Base64 解码失败".to_string())?;
    if bytes.is_empty() || bytes.len() > MAX_SINGLE_BLOB_BYTES {
        return Err("缓存音频体积无效或超出 25 MiB 限制".into());
    }
    let root = cache_root(&app)?;
    let lock = std::sync::Arc::clone(&state.lock);
    let stats = tauri::async_runtime::spawn_blocking(move || -> Result<TtsCacheStats, String> {
        let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
        let mut index = load_index(&root);
        let key_hash = sha256_hex(&args.cache_key);
        let book_hash = book_hash_of(&args.book_id);
        let ext = ext_for_content_type(&args.content_type).to_string();
        let now = now_ms();

        if args.pinned == Some(true) {
            index.pinned_books.insert(
                args.book_id.clone(),
                PinnedBookMeta {
                    book_id: args.book_id.clone(),
                    book_title: args.book_title.clone(),
                    pinned_at: now,
                },
            );
        }

        let dir = root.join(BLOBS_DIR_NAME).join(&book_hash);
        std::fs::create_dir_all(&dir).map_err(|_| "创建书籍音频缓存目录失败".to_string())?;
        let dest = blob_path(&root, &book_hash, &key_hash, &ext);
        let tmp = dest.with_extension(format!("{ext}.tmp"));
        std::fs::write(&tmp, &bytes).map_err(|_| "写入音频缓存文件失败".to_string())?;
        if dest.exists() {
            let _ = std::fs::remove_file(&dest);
        }
        std::fs::rename(&tmp, &dest).map_err(|_| {
            let _ = std::fs::remove_file(&tmp);
            "提交音频缓存文件失败".to_string()
        })?;

        if let Some(prev) = index.entries.get(&key_hash) {
            if prev.ext != ext || prev.book_hash != book_hash {
                remove_blob_file(&root, prev);
            }
        }

        index.entries.insert(
            key_hash.clone(),
            CacheEntry {
                key_hash: key_hash.clone(),
                book_id: args.book_id,
                book_hash,
                book_title: args.book_title,
                chapter_index: args.chapter_index,
                chunk_id: args.chunk_id,
                content_type: args.content_type,
                ext,
                size_bytes: bytes.len() as u64,
                created_at: now,
                last_access_at: now,
                cache_key: Some(args.cache_key),
                text_hash: args.text_hash,
                built_rate: args.built_rate,
                provider_type: args.provider_type,
                provider_id: args.provider_id,
            },
        );

        if let Some(limit) = args.max_temp_bytes {
            evict_unpinned_to_limit(&root, &mut index, limit, Some(&key_hash));
        }

        save_index(&root, &index)?;
        Ok(compute_stats(&index))
    })
    .await
    .map_err(|_| "写入音频缓存任务异常中止".to_string())??;

    Ok(stats)
}

#[tauri::command]
pub async fn tts_cache_has_batch(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
    cache_keys: Vec<String>,
) -> Result<Vec<String>, String> {
    if cache_keys.is_empty() {
        return Ok(Vec::new());
    }
    let root = cache_root(&app)?;
    let lock = std::sync::Arc::clone(&state.lock);
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<String>, String> {
        let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
        let index = load_index(&root);
        let mut found = Vec::new();
        for key in cache_keys {
            let hash = sha256_hex(&key);
            if let Some(entry) = index.entries.get(&hash) {
                let path = blob_path(&root, &entry.book_hash, &entry.key_hash, &entry.ext);
                if path.is_file() {
                    found.push(key);
                }
            }
        }
        Ok(found)
    })
    .await
    .map_err(|_| "查询音频缓存任务异常中止".to_string())?
}

#[tauri::command]
pub async fn tts_cache_stats(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
) -> Result<TtsCacheStats, String> {
    let root = cache_root(&app)?;
    let lock = std::sync::Arc::clone(&state.lock);
    tauri::async_runtime::spawn_blocking(move || -> Result<TtsCacheStats, String> {
        let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
        let index = load_index(&root);
        Ok(compute_stats(&index))
    })
    .await
    .map_err(|_| "统计音频缓存失败".to_string())?
}

#[tauri::command]
pub async fn tts_cache_set_book_pinned(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
    book_id: String,
    book_title: Option<String>,
    pinned: bool,
    max_temp_bytes: Option<u64>,
) -> Result<TtsCacheStats, String> {
    let trimmed_id = book_id.trim().to_string();
    if trimmed_id.is_empty() {
        return Err("书籍标识为空".into());
    }
    let root = cache_root(&app)?;
    let lock = std::sync::Arc::clone(&state.lock);
    tauri::async_runtime::spawn_blocking(move || -> Result<TtsCacheStats, String> {
        let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
        let mut index = load_index(&root);
        if pinned {
            index.pinned_books.insert(
                trimmed_id.clone(),
                PinnedBookMeta {
                    book_id: trimmed_id,
                    book_title: book_title.unwrap_or_default(),
                    pinned_at: now_ms(),
                },
            );
        } else {
            index.pinned_books.remove(&trimmed_id);
            if let Some(limit) = max_temp_bytes {
                evict_unpinned_to_limit(&root, &mut index, limit, None);
            }
        }
        save_index(&root, &index)?;
        Ok(compute_stats(&index))
    })
    .await
    .map_err(|_| "更新有声书保护状态失败".to_string())?
}

#[tauri::command]
pub async fn tts_cache_clear(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
    mode: String,
    book_id: Option<String>,
) -> Result<TtsCacheStats, String> {
    let root = cache_root(&app)?;
    let lock = std::sync::Arc::clone(&state.lock);
    tauri::async_runtime::spawn_blocking(move || -> Result<TtsCacheStats, String> {
        let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
        let mut index = load_index(&root);
        clear_entries_internal(&root, &mut index, &mode, book_id.as_deref())?;
        save_index(&root, &index)?;
        Ok(compute_stats(&index))
    })
    .await
    .map_err(|_| "清理音频缓存失败".to_string())?
}

#[tauri::command]
pub async fn tts_cache_export_chapter(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
    args: TtsCacheExportChapterArgs,
) -> Result<Option<TtsCacheExportResult>, String> {
    #[cfg(not(desktop))]
    {
        let _ = (app, state, args);
        return Err("当前平台暂不支持导出章节音频文件".into());
    }
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;

        let root = cache_root(&app)?;
        let (stitched, ext) = {
            let lock = std::sync::Arc::clone(&state.lock);
            let root_clone = root.clone();
            let args_clone = args.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
                let index = load_index(&root_clone);
                build_chapter_export_bytes(&root_clone, &index, &args_clone)
            })
            .await
            .map_err(|_| "拼接章节音频失败".to_string())??
        };

        let suggested_name = format!(
            "{:03}-{}.{}",
            args.chapter_index.saturating_add(1),
            sanitize_export_filename(&args.chapter_title),
            ext
        );
        let picked = app
            .dialog()
            .file()
            .add_filter("音频文件", &[ext])
            .set_file_name(&suggested_name)
            .blocking_save_file();
        let Some(file_path) = picked else {
            return Ok(None);
        };
        let target = file_path
            .into_path()
            .map_err(|_| "所选保存路径无效".to_string())?;
        let size_bytes = stitched.len() as u64;
        let file_name = target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&suggested_name)
            .to_string();

        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            let tmp = target.with_extension(format!("{ext}.tmp"));
            std::fs::write(&tmp, &stitched).map_err(|err| format!("写入导出文件失败：{err}"))?;
            replace_file_atomically(&tmp, &target).map_err(|err| {
                let _ = std::fs::remove_file(&tmp);
                format!("保存导出文件失败：{err}")
            })?;
            Ok(())
        })
        .await
        .map_err(|_| "保存导出文件任务异常中止".to_string())??;

        Ok(Some(TtsCacheExportResult {
            file_name,
            size_bytes,
            ext: ext.to_string(),
        }))
    }
}

#[tauri::command]
pub async fn tts_cache_export_chapters_dir(
    app: AppHandle,
    state: State<'_, TtsAudioCacheState>,
    args: TtsCacheExportBatchArgs,
) -> Result<Option<TtsCacheBatchExportResult>, String> {
    #[cfg(not(desktop))]
    {
        let _ = (app, state, args);
        return Err("当前平台暂不支持批量导出章节音频".into());
    }
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;

        if args.chapters.is_empty() {
            return Err("没有可导出的已完成章节".into());
        }
        let picked = app.dialog().file().blocking_pick_folder();
        let Some(folder_path) = picked else {
            return Ok(None);
        };
        let target_dir = folder_path
            .into_path()
            .map_err(|_| "所选导出目录无效".to_string())?;
        let book_dir = target_dir.join(sanitize_export_filename(&args.book_title));

        let root = cache_root(&app)?;
        let lock = std::sync::Arc::clone(&state.lock);
        let result = tauri::async_runtime::spawn_blocking(move || -> Result<TtsCacheBatchExportResult, String> {
            let _guard = lock.lock().map_err(|_| "音频缓存锁异常".to_string())?;
            let index = load_index(&root);
            std::fs::create_dir_all(&book_dir)
                .map_err(|err| format!("创建导出目录失败：{err}"))?;
            let mut exported_count = 0u32;
            let mut total_bytes = 0u64;
            for chapter in &args.chapters {
                let (stitched, ext) = build_chapter_export_bytes(&root, &index, chapter)?;
                let name = format!(
                    "{:03}-{}.{}",
                    chapter.chapter_index.saturating_add(1),
                    sanitize_export_filename(&chapter.chapter_title),
                    ext
                );
                let out_path = book_dir.join(&name);
                let tmp = out_path.with_extension(format!("{ext}.tmp"));
                std::fs::write(&tmp, &stitched)
                    .map_err(|err| format!("写入导出文件失败：{err}"))?;
                replace_file_atomically(&tmp, &out_path).map_err(|err| {
                    let _ = std::fs::remove_file(&tmp);
                    format!("保存导出文件失败：{err}")
                })?;
                exported_count += 1;
                total_bytes = total_bytes.saturating_add(stitched.len() as u64);
            }
            Ok(TtsCacheBatchExportResult {
                exported_count,
                total_bytes,
            })
        })
        .await
        .map_err(|_| "批量导出任务异常中止".to_string())??;

        Ok(Some(result))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_wav(samples: &[i16], sample_rate: u32) -> Vec<u8> {
        let data_bytes = (samples.len() * 2) as u32;
        let mut out = Vec::with_capacity(44 + data_bytes as usize);
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        out.extend_from_slice(b"WAVE");
        out.extend_from_slice(b"fmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&sample_rate.to_le_bytes());
        out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        out.extend_from_slice(&2u16.to_le_bytes());
        out.extend_from_slice(&16u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&data_bytes.to_le_bytes());
        for s in samples {
            out.extend_from_slice(&s.to_le_bytes());
        }
        out
    }

    #[test]
    fn evicts_oldest_unpinned_entries_and_protects_audiobooks() {
        let root = std::env::temp_dir().join(format!("homura_tts_cache_evict_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let mut index = CacheIndex::default();

        index.pinned_books.insert(
            "book_pin".to_string(),
            PinnedBookMeta {
                book_id: "book_pin".to_string(),
                book_title: "有声书A".to_string(),
                pinned_at: 1,
            },
        );
        index.entries.insert(
            "h_pin".to_string(),
            CacheEntry {
                key_hash: "h_pin".to_string(),
                book_id: "book_pin".to_string(),
                book_hash: "bh_pin".to_string(),
                book_title: "有声书A".to_string(),
                chapter_index: 0,
                chunk_id: "c0".to_string(),
                content_type: "audio/wav".to_string(),
                ext: "wav".to_string(),
                size_bytes: 500,
                created_at: 1,
                last_access_at: 1,
                cache_key: None,
                text_hash: None,
                built_rate: None,
                provider_type: None,
                provider_id: None,
            },
        );
        index.entries.insert(
            "h_old".to_string(),
            CacheEntry {
                key_hash: "h_old".to_string(),
                book_id: "book_tmp".to_string(),
                book_hash: "bh_tmp".to_string(),
                book_title: "临时书".to_string(),
                chapter_index: 0,
                chunk_id: "c0".to_string(),
                content_type: "audio/wav".to_string(),
                ext: "wav".to_string(),
                size_bytes: 300,
                created_at: 2,
                last_access_at: 2,
                cache_key: None,
                text_hash: None,
                built_rate: None,
                provider_type: None,
                provider_id: None,
            },
        );
        index.entries.insert(
            "h_new".to_string(),
            CacheEntry {
                key_hash: "h_new".to_string(),
                book_id: "book_tmp".to_string(),
                book_hash: "bh_tmp".to_string(),
                book_title: "临时书".to_string(),
                chapter_index: 0,
                chunk_id: "c1".to_string(),
                content_type: "audio/wav".to_string(),
                ext: "wav".to_string(),
                size_bytes: 300,
                created_at: 10,
                last_access_at: 10,
                cache_key: None,
                text_hash: None,
                built_rate: None,
                provider_type: None,
                provider_id: None,
            },
        );

        assert!(evict_unpinned_to_limit(&root, &mut index, 400, Some("h_new")));
        assert!(index.entries.contains_key("h_pin"), "受保护有声书绝不能被淘汰");
        assert!(!index.entries.contains_key("h_old"), "最旧的临时条目应被淘汰");
        assert!(index.entries.contains_key("h_new"), "最新写入条目应保留");

        // mode=temp 只清临时条目
        clear_entries_internal(&root, &mut index, "temp", None).unwrap();
        assert!(index.entries.contains_key("h_pin"));
        assert!(!index.entries.contains_key("h_new"));

        // mode=book 清指定受保护书籍
        clear_entries_internal(&root, &mut index, "book", Some("book_pin")).unwrap();
        assert!(index.entries.is_empty());
        assert!(index.pinned_books.is_empty());
    }

    #[test]
    fn stitches_wav_chunks_with_160ms_paragraph_pause() {
        let w1 = make_wav(&[100, -100, 200], 1000);
        let w2 = make_wav(&[300, -300], 1000);
        let stitched = stitch_wav_chunks(&[(&w1, false), (&w2, true)]).unwrap();
        let parsed = parse_wav_pcm(&stitched).unwrap();
        assert_eq!(parsed.sample_rate, 1000);
        // 3 + 160 (160ms @ 1kHz) + 2 = 165 samples = 330 bytes
        assert_eq!(parsed.pcm.len(), 330);
        let first_s = i16::from_le_bytes([parsed.pcm[0], parsed.pcm[1]]);
        let last_s = i16::from_le_bytes([parsed.pcm[328], parsed.pcm[329]]);
        assert_eq!(first_s, 100);
        assert_eq!(last_s, -300);
    }

    #[test]
    fn strips_id3v2_and_id3v1_mp3_tags() {
        let mut raw = Vec::new();
        raw.extend_from_slice(b"ID3\x04\x00\x00\x00\x00\x00\x04TEST");
        raw.extend_from_slice(&[0xff, 0xfb, 0x90, 0x00, 0x01, 0x02]);
        raw.extend_from_slice(b"TAG");
        raw.resize(raw.len() + 125, 0);
        let stripped = strip_mp3_tags(&raw);
        assert_eq!(stripped, &[0xff, 0xfb, 0x90, 0x00, 0x01, 0x02]);
    }

    #[test]
    fn sanitizes_export_filenames() {
        assert_eq!(sanitize_export_filename("第一章: 夜雨/归途?.txt"), "第一章_ 夜雨_归途_.txt");
        assert_eq!(sanitize_export_filename("///"), "___");
        assert_eq!(sanitize_export_filename("..."), "chapter");
    }

    #[test]
    fn deserializes_legacy_index_without_new_fields() {
        let legacy = r#"{
            "version": 1,
            "entries": {
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": {
                    "keyHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "bookId": "book-1",
                    "bookHash": "bh1",
                    "bookTitle": "旧书",
                    "chapterIndex": 2,
                    "chunkId": "c2:0-3",
                    "contentType": "audio/wav",
                    "ext": "wav",
                    "sizeBytes": 128,
                    "createdAt": 100,
                    "lastAccessAt": 200
                }
            },
            "pinnedBooks": {
                "book-1": { "bookId": "book-1", "bookTitle": "旧书", "pinnedAt": 100 }
            }
        }"#;
        let index: CacheIndex = serde_json::from_str(legacy).unwrap();
        let entry = index
            .entries
            .get("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
            .unwrap();
        assert_eq!(entry.chunk_id, "c2:0-3");
        assert!(entry.cache_key.is_none());
        assert!(entry.text_hash.is_none());
        assert!(entry.built_rate.is_none());
        assert!(entry.provider_type.is_none());
        assert!(entry.provider_id.is_none());
    }

    #[test]
    fn lists_only_existing_blobs_and_reads_by_validated_hash() {
        let root = std::env::temp_dir().join(format!("homura_tts_cache_hash_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let valid_hash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let missing_hash = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
        let dir = root.join(BLOBS_DIR_NAME).join("bh_1");
        std::fs::create_dir_all(&dir).unwrap();
        let wav = make_wav(&[10, 20, 30], 1000);
        std::fs::write(dir.join(format!("{valid_hash}.wav")), &wav).unwrap();

        let mut index = CacheIndex::default();
        index.pinned_books.insert(
            "book-1".to_string(),
            PinnedBookMeta {
                book_id: "book-1".to_string(),
                book_title: "书1".to_string(),
                pinned_at: 1,
            },
        );
        index.entries.insert(
            valid_hash.to_string(),
            CacheEntry {
                key_hash: valid_hash.to_string(),
                book_id: "book-1".to_string(),
                book_hash: "bh_1".to_string(),
                book_title: "书1".to_string(),
                chapter_index: 1,
                chunk_id: "c1:0-2".to_string(),
                content_type: "audio/wav".to_string(),
                ext: "wav".to_string(),
                size_bytes: wav.len() as u64,
                created_at: 50,
                last_access_at: 50,
                cache_key: Some("k1".to_string()),
                text_hash: Some("abcdef0123456789".to_string()),
                built_rate: Some(1.0),
                provider_type: Some("local-qwen3".to_string()),
                provider_id: Some("p1".to_string()),
            },
        );
        index.entries.insert(
            missing_hash.to_string(),
            CacheEntry {
                key_hash: missing_hash.to_string(),
                book_id: "book-1".to_string(),
                book_hash: "bh_1".to_string(),
                book_title: "书1".to_string(),
                chapter_index: 2,
                chunk_id: "c2:0-1".to_string(),
                content_type: "audio/wav".to_string(),
                ext: "wav".to_string(),
                size_bytes: 10,
                created_at: 60,
                last_access_at: 60,
                cache_key: None,
                text_hash: None,
                built_rate: None,
                provider_type: None,
                provider_id: None,
            },
        );

        let listed = list_book_entries_internal(&root, &index, "book-1");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].key_hash, valid_hash);
        assert!(listed[0].pinned);
        assert_eq!(listed[0].built_rate, Some(1.0));

        assert!(get_audio_by_hash_internal(&root, &mut index, "../etc/passwd").unwrap().is_none());
        assert!(get_audio_by_hash_internal(&root, &mut index, "0123456789ABCDEF").unwrap().is_none());
        let hit = get_audio_by_hash_internal(&root, &mut index, valid_hash).unwrap().unwrap();
        assert_eq!(hit.size_bytes, wav.len() as u64);

        let _ = std::fs::remove_dir_all(&root);
    }
}
