use base64::{engine::general_purpose::STANDARD, Engine as _};
use encoding_rs::{Encoding, UTF_8, WINDOWS_1252};
use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Manager};

const SOURCE_ROOT: &str = "homura-native-sources";
const MAX_MOBI_BYTES: usize = 32 * 1024 * 1024;
const MAX_MOBI_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_MOBI_TEXT_BYTES: usize = 128 * 1024 * 1024;
const MAX_REC0_BYTES: usize = 4 * 1024 * 1024;
const MAX_COVER_BYTES: usize = 20 * 1024 * 1024;
const MAX_FULL_NAME_BYTES: usize = 65_536;
const MAX_BASE64_CHARS: usize = ((MAX_MOBI_BYTES + 2) / 3) * 4 + 4;
const MAX_PDB_RECORDS: usize = 100_000;
const MAX_IMAGE_SCAN_RECORDS: usize = 20_000;
const NOVEL_EARLY_EXIT_CHARS: usize = 2000;
const MANGA_MIN_IMAGES: usize = 6;
const NO_RECORD_INDEX: u32 = u32::MAX;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobiImageRecord {
    pub recindex: u32,
    pub start: usize,
    pub end: usize,
    pub mime: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobiContainer {
    pub title: String,
    pub raw_text: String,
    pub compression: u16,
    pub encoding: String,
    pub cde_type: String,
    pub writing_mode: String,
    pub page_progression: String,
    pub image_records: Vec<MobiImageRecord>,
    pub cover: Option<MobiImageRecord>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobiFileMetadata {
    pub title: String,
    pub is_kf8: bool,
    pub book_type: String,
    pub page_count: u32,
    pub cde_type: String,
    pub writing_mode: String,
    pub page_progression: String,
    pub reading_direction: String,
    pub compression: u16,
    pub encoding: String,
    pub image_count: u32,
    pub cover_base64: Option<String>,
    pub cover_mime: Option<String>,
    pub cover_is_thumb: bool,
}

#[derive(Default)]
struct Exth {
    cover_offset: Option<u32>,
    kf8_boundary: Option<u32>,
    cde_type: String,
    writing_mode: String,
    page_progression: String,
    title: String,
}

fn read_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let end = offset.checked_add(2)?;
    let slice = bytes.get(offset..end)?;
    Some(u16::from_be_bytes([slice[0], slice[1]]))
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let end = offset.checked_add(4)?;
    let slice = bytes.get(offset..end)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn decode_text(bytes: &[u8], encoding: &'static Encoding) -> String {
    let (text, _) = encoding.decode_with_bom_removal(bytes);
    text.trim_end_matches('\0').trim().to_string()
}

fn read_pdb_records(bytes: &[u8]) -> Result<Vec<usize>, String> {
    let count =
        read_u16(bytes, 76).ok_or_else(|| "MOBI_BAD_FILE: 文件记录表为空".to_string())? as usize;
    if count == 0 || count > MAX_PDB_RECORDS {
        return Err("MOBI_BAD_FILE: 文件记录表无效".to_string());
    }
    let table_end = 78usize
        .checked_add(
            count
                .checked_mul(8)
                .ok_or_else(|| "MOBI_BAD_FILE: 文件记录表过大".to_string())?,
        )
        .ok_or_else(|| "MOBI_BAD_FILE: 文件记录表过大".to_string())?;
    if table_end > bytes.len() {
        return Err("MOBI_BAD_FILE: 文件记录表越界".to_string());
    }

    let mut starts = Vec::with_capacity(count + 1);
    for index in 0..count {
        let start = read_u32(bytes, 78 + index * 8)
            .ok_or_else(|| "MOBI_BAD_FILE: 文件记录偏移损坏".to_string())?
            as usize;
        if start < table_end || start >= bytes.len() {
            return Err("MOBI_BAD_FILE: 文件记录偏移越界".to_string());
        }
        starts.push(start);
    }
    starts.push(bytes.len());
    for pair in starts.windows(2) {
        if pair[1] < pair[0] {
            return Err("MOBI_BAD_FILE: 文件记录顺序损坏".to_string());
        }
    }
    Ok(starts)
}

fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47]) {
        Some("image/png")
    } else if bytes.starts_with(b"GIF") {
        Some("image/gif")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn read_backward_varint(rec: &[u8], end: usize) -> usize {
    let mut value = 0usize;
    let mut shift = 0u32;
    let mut pos = end;
    while pos > 0 && shift < 28 {
        pos -= 1;
        let b = rec[pos];
        value |= ((b & 0x7f) as usize) << shift;
        shift += 7;
        if b & 0x80 != 0 {
            break;
        }
    }
    value
}

fn strip_extra_record_data(rec: &[u8], extra_data_flags: u16) -> &[u8] {
    if extra_data_flags == 0 || rec.is_empty() {
        return rec;
    }
    let mut end = rec.len();
    let mut flags = extra_data_flags >> 1;
    while flags > 0 && end > 0 {
        if flags & 1 != 0 {
            let size = read_backward_varint(rec, end);
            if size == 0 || size > end {
                break;
            }
            end -= size;
        }
        flags >>= 1;
    }
    if (extra_data_flags & 1) != 0 && end > 0 {
        let overlap = ((rec[end - 1] & 0x03) + 1) as usize;
        if overlap <= end {
            end -= overlap;
        }
    }
    &rec[..end]
}

fn image_record_at(
    bytes: &[u8],
    starts: &[usize],
    record_index: usize,
) -> Option<(usize, usize, &'static str)> {
    let from = *starts.get(record_index)?;
    let to = starts
        .get(record_index + 1)
        .copied()
        .unwrap_or(bytes.len())
        .min(bytes.len());
    if from >= to || from >= bytes.len() {
        return None;
    }
    let mime = image_mime(bytes.get(from..to)?)?;
    Some((from, to, mime))
}

fn read_exth(bytes: &[u8], rec0: usize, mobi_length: u32) -> Exth {
    let mut result = Exth::default();
    let base = rec0
        .checked_add(16)
        .and_then(|value| value.checked_add(mobi_length as usize));
    let Some(base) = base else {
        return result;
    };
    if !bytes
        .get(base..base.saturating_add(4))
        .is_some_and(|value| value == b"EXTH")
    {
        return result;
    }

    let Some(length) = read_u32(bytes, base + 4).map(|value| value as usize) else {
        return result;
    };
    let Some(count) = read_u32(bytes, base + 8).map(|value| value as usize) else {
        return result;
    };
    let limit = base.saturating_add(length).min(bytes.len());
    let mut offset = base + 12;
    for _ in 0..count {
        let Some(end) = offset.checked_add(8) else {
            break;
        };
        if end > limit {
            break;
        }
        let Some(id) = read_u32(bytes, offset) else {
            break;
        };
        let Some(length) = read_u32(bytes, offset + 4).map(|value| value as usize) else {
            break;
        };
        let Some(record_end) = offset.checked_add(length) else {
            break;
        };
        if length < 8 || record_end > limit {
            break;
        }
        let value = &bytes[offset + 8..record_end];
        match id {
            121 => {
                if let Some(boundary) = read_u32(bytes, offset + 8) {
                    if boundary > 0 && boundary != u32::MAX {
                        result.kf8_boundary = Some(boundary);
                    }
                }
            }
            201 => result.cover_offset = read_u32(bytes, offset + 8),
            123 => result.cde_type = decode_text(value, UTF_8).to_lowercase(),
            525 => result.writing_mode = decode_text(value, UTF_8).to_lowercase(),
            527 => result.page_progression = decode_text(value, UTF_8).to_lowercase(),
            503 => result.title = decode_text(value, UTF_8),
            _ => {}
        }
        offset = record_end;
    }
    result
}

fn decompress_palm_doc(src: &[u8], limit: usize) -> Vec<u8> {
    let mut output = vec![0u8; limit];
    let mut input_offset = 0usize;
    let mut output_offset = 0usize;

    while input_offset < src.len() && output_offset < limit {
        let byte = src[input_offset];
        input_offset += 1;
        if (1..=8).contains(&byte) {
            for _ in 0..byte {
                if input_offset >= src.len() || output_offset >= limit {
                    break;
                }
                output[output_offset] = src[input_offset];
                input_offset += 1;
                output_offset += 1;
            }
        } else if byte <= 0x7f {
            output[output_offset] = byte;
            output_offset += 1;
        } else if byte <= 0xbf {
            let Some(&next) = src.get(input_offset) else {
                break;
            };
            input_offset += 1;
            let packed = ((byte as u16) << 8) | next as u16;
            let distance = ((packed >> 3) & 0x07ff) as usize;
            let length = ((packed & 0x0007) + 3) as usize;
            if distance == 0 || distance > output_offset {
                continue;
            }
            for _ in 0..length {
                if output_offset >= limit {
                    break;
                }
                output[output_offset] = output[output_offset - distance];
                output_offset += 1;
            }
        } else {
            if output_offset < limit {
                output[output_offset] = 0x20;
                output_offset += 1;
            }
            if output_offset < limit {
                output[output_offset] = byte ^ 0x80;
                output_offset += 1;
            }
        }
    }

    output.truncate(output_offset);
    output
}

fn parse_mobi_container_bytes(bytes: &[u8], fallback_title: &str) -> Result<MobiContainer, String> {
    if bytes.len() < 90 {
        return Err("MOBI_BAD_FILE: 文件过小，不是有效的 MOBI".to_string());
    }

    let starts = read_pdb_records(bytes)?;
    let rec0 = starts[0];
    let compression =
        read_u16(bytes, rec0).ok_or_else(|| "MOBI_BAD_FILE: 缺少压缩信息".to_string())?;
    let text_length = read_u32(bytes, rec0 + 4)
        .ok_or_else(|| "MOBI_BAD_FILE: 缺少正文长度".to_string())? as usize;
    if text_length > MAX_MOBI_TEXT_BYTES {
        return Err("MOBI_TOO_LARGE: MOBI 解压正文超出安全上限".to_string());
    }
    let text_record_count = read_u16(bytes, rec0 + 8)
        .ok_or_else(|| "MOBI_BAD_FILE: 缺少正文记录数".to_string())?
        as usize;
    // 与 JS 兜底保持一致：记录大小为 0 时按 PalmDOC 默认的 4096 字节处理。
    let record_size = read_u16(bytes, rec0 + 10)
        .filter(|value| *value > 0)
        .unwrap_or(4096) as usize;
    let encryption =
        read_u16(bytes, rec0 + 12).ok_or_else(|| "MOBI_BAD_FILE: 缺少加密信息".to_string())?;

    let header_end = rec0
        .checked_add(20)
        .ok_or_else(|| "MOBI_BAD_FILE: MOBI 头越界".to_string())?;
    if bytes.get(rec0 + 16..header_end) != Some(b"MOBI") {
        return Err("MOBI_BAD_FILE: 不是有效的 MOBI / AZW3 格式".to_string());
    }
    if encryption != 0 {
        return Err("MOBI_DRM: 该电子书带有 DRM 加密，暂不支持打开".to_string());
    }
    if compression != 1 && compression != 2 {
        return Err("MOBI_COMPRESSION: 该文件使用 Huffman 压缩，暂不支持".to_string());
    }

    let mobi_length = read_u32(bytes, rec0 + 20).unwrap_or(0);
    let mobi_version = read_u32(bytes, rec0 + 36).unwrap_or(0);
    let exth = read_exth(bytes, rec0, mobi_length);
    if mobi_version >= 8 || exth.kf8_boundary.is_some() {
        return Err("NATIVE_UNSUPPORTED: KF8/AZW3 由前端完整解析".to_string());
    }
    let text_encoding_raw = read_u32(bytes, rec0 + 28).unwrap_or(0);
    let encoding = if text_encoding_raw == 65001 {
        UTF_8
    } else {
        WINDOWS_1252
    };
    let encoding_name = if text_encoding_raw == 65001 {
        "utf-8"
    } else {
        "windows-1252"
    };
    let first_image = read_u32(bytes, rec0 + 0x6c).unwrap_or(0) as usize;
    let full_name_offset = read_u32(bytes, rec0 + 0x54).unwrap_or(0) as usize;
    let full_name_length =
        (read_u32(bytes, rec0 + 0x58).unwrap_or(0) as usize).min(MAX_FULL_NAME_BYTES);
    let header_title = if full_name_length > 0 && full_name_offset > 0 {
        rec0.checked_add(full_name_offset)
            .and_then(|start| start.checked_add(full_name_length).map(|end| (start, end)))
            .and_then(|(start, end)| bytes.get(start..end))
            .map(|value| decode_text(value, encoding))
            .unwrap_or_default()
    } else {
        String::new()
    };

    let mut chunks = Vec::new();
    let mut produced = 0usize;
    for index in 0..text_record_count {
        let from = *starts
            .get(index + 1)
            .ok_or_else(|| "MOBI_BAD_FILE: 正文记录索引越界".to_string())?;
        let to = starts
            .get(index + 2)
            .copied()
            .unwrap_or(bytes.len())
            .min(bytes.len());
        if from >= bytes.len() {
            break;
        }
        if text_length <= produced {
            break;
        }
        let want = record_size.min(text_length - produced);
        if want == 0 {
            break;
        }
        if from > to {
            return Err("MOBI_BAD_FILE: 正文记录范围损坏".to_string());
        }
        let chunk = if compression == 1 {
            bytes
                .get(from..to.min(from.saturating_add(want)))
                .ok_or_else(|| "MOBI_BAD_FILE: 正文记录越界".to_string())?
                .to_vec()
        } else {
            decompress_palm_doc(
                bytes
                    .get(from..to)
                    .ok_or_else(|| "MOBI_BAD_FILE: 正文记录越界".to_string())?,
                want,
            )
        };
        produced = produced.saturating_add(chunk.len());
        if produced > MAX_MOBI_TEXT_BYTES {
            return Err("MOBI_TOO_LARGE: MOBI 解压正文超出安全上限".to_string());
        }
        chunks.extend_from_slice(&chunk);
    }
    if produced == 0 {
        return Err("MOBI_BAD_FILE: MOBI 正文为空".to_string());
    }
    let raw_text = decode_text(&chunks, encoding);
    if raw_text.is_empty() {
        return Err("MOBI_BAD_FILE: MOBI 正文解码失败".to_string());
    }

    let record_count = starts.len().saturating_sub(1);
    let mut image_records = Vec::new();
    if first_image < record_count {
        for record_index in first_image..record_count {
            if let Some((start, end, mime)) = image_record_at(bytes, &starts, record_index) {
                image_records.push(MobiImageRecord {
                    recindex: (record_index - first_image + 1) as u32,
                    start,
                    end,
                    mime: mime.to_string(),
                });
            }
        }
    }

    let cover_index = exth
        .cover_offset
        .map(|offset| first_image.saturating_add(offset as usize))
        .unwrap_or(first_image);
    let cover = image_record_at(bytes, &starts, cover_index)
        .or_else(|| image_record_at(bytes, &starts, first_image))
        .map(|(start, end, mime)| MobiImageRecord {
            recindex: cover_index.saturating_sub(first_image) as u32 + 1,
            start,
            end,
            mime: mime.to_string(),
        });

    let title = if !exth.title.trim().is_empty() {
        exth.title.trim().to_string()
    } else if !header_title.is_empty() {
        header_title
    } else {
        fallback_title.to_string()
    };

    Ok(MobiContainer {
        title,
        raw_text,
        compression,
        encoding: encoding_name.to_string(),
        cde_type: exth.cde_type,
        writing_mode: exth.writing_mode,
        page_progression: exth.page_progression,
        image_records,
        cover,
    })
}

#[tauri::command(async)]
pub fn parse_mobi_container(
    bytes_base64: String,
    fallback_title: String,
) -> Result<MobiContainer, String> {
    if bytes_base64.len() > MAX_BASE64_CHARS {
        return Err("MOBI_TOO_LARGE: MOBI 文件过大".to_string());
    }
    let bytes = STANDARD
        .decode(bytes_base64.as_bytes())
        .map_err(|_| "MOBI_BAD_FILE: MOBI 字节数据无效".to_string())?;
    if bytes.len() > MAX_MOBI_BYTES {
        return Err("MOBI_TOO_LARGE: MOBI 文件过大".to_string());
    }
    let fallback_title = if fallback_title.trim().is_empty() {
        "MOBI"
    } else {
        fallback_title.as_str()
    };
    parse_mobi_container_bytes(&bytes, fallback_title)
}

fn resolve_native_source_path_in(data_root: &Path, raw: &str) -> Result<PathBuf, String> {
    if raw.trim().is_empty() || raw.len() > 4096 || raw.chars().any(|ch| ch.is_control()) {
        return Err("NATIVE_INVALID_DATA: 原文件路径无效".to_string());
    }
    let candidate = Path::new(raw);
    if candidate
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("NATIVE_SECURITY_LIMIT: 原文件路径包含目录穿越".to_string());
    }
    let source_root = data_root
        .join(SOURCE_ROOT)
        .canonicalize()
        .map_err(|error| format!("NATIVE_INVALID_DATA: 原文件目录不可用：{error}"))?;
    let candidate = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        data_root.join(candidate)
    };
    let file = candidate
        .canonicalize()
        .map_err(|error| format!("NATIVE_INVALID_DATA: 原文件不存在：{error}"))?;
    if !file.starts_with(&source_root) {
        return Err("NATIVE_SECURITY_LIMIT: 原文件路径不在存档目录内".to_string());
    }
    if !file.is_file() {
        return Err("NATIVE_INVALID_DATA: 原文件路径不是普通文件".to_string());
    }
    Ok(file)
}

fn resolve_native_source_path(app: &AppHandle, raw: &str) -> Result<PathBuf, String> {
    if let Some(reference_path) = crate::native_reference::resolve_archive_spec(app, raw)? {
        return Ok(reference_path);
    }
    let data_root = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("NATIVE_COMMAND_FAILED: 无法定位 AppData：{error}"))?;
    resolve_native_source_path_in(&data_root, raw)
}

fn read_exact_at(file: &mut File, offset: u64, len: usize) -> Result<Vec<u8>, String> {
    file.seek(SeekFrom::Start(offset))
        .map_err(|error| format!("NATIVE_COMMAND_FAILED: 定位 MOBI 数据失败：{error}"))?;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf)
        .map_err(|error| format!("MOBI_BAD_FILE: 读取 MOBI 数据失败：{error}"))?;
    Ok(buf)
}

fn read_record_capped(
    file: &mut File,
    starts: &[u64],
    record_index: usize,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    let from = *starts
        .get(record_index)
        .ok_or_else(|| "MOBI_BAD_FILE: 文件记录索引越界".to_string())?;
    let to = *starts
        .get(record_index + 1)
        .ok_or_else(|| "MOBI_BAD_FILE: 文件记录索引越界".to_string())?;
    if to <= from {
        return Ok(Vec::new());
    }
    let want = ((to - from) as usize).min(max_bytes);
    read_exact_at(file, from, want)
}

fn read_pdb_record_starts_from_file(file: &mut File, file_len: u64) -> Result<Vec<u64>, String> {
    if !(90..=MAX_MOBI_FILE_BYTES).contains(&file_len) {
        if file_len > MAX_MOBI_FILE_BYTES {
            return Err("NATIVE_LIMIT_EXCEEDED: MOBI 文件超过 4 GiB 上限".to_string());
        }
        return Err("MOBI_BAD_FILE: 文件过小，不是有效的 MOBI / AZW3".to_string());
    }
    let header = read_exact_at(file, 0, 78)?;
    let count =
        read_u16(&header, 76).ok_or_else(|| "MOBI_BAD_FILE: 文件记录表为空".to_string())? as usize;
    if count == 0 || count > MAX_PDB_RECORDS {
        return Err("MOBI_BAD_FILE: 文件记录表无效".to_string());
    }
    let table_len = count
        .checked_mul(8)
        .ok_or_else(|| "MOBI_BAD_FILE: 文件记录表过大".to_string())?;
    let table_end = 78u64
        .checked_add(table_len as u64)
        .ok_or_else(|| "MOBI_BAD_FILE: 文件记录表过大".to_string())?;
    if table_end > file_len {
        return Err("MOBI_BAD_FILE: 文件记录表越界".to_string());
    }

    let table = read_exact_at(file, 78, table_len)?;
    let mut starts = Vec::with_capacity(count + 1);
    for index in 0..count {
        let start = read_u32(&table, index * 8)
            .ok_or_else(|| "MOBI_BAD_FILE: 文件记录偏移损坏".to_string())?
            as u64;
        if start < table_end || start >= file_len {
            return Err("MOBI_BAD_FILE: 文件记录偏移越界".to_string());
        }
        starts.push(start);
    }
    starts.push(file_len);
    for pair in starts.windows(2) {
        if pair[1] < pair[0] {
            return Err("MOBI_BAD_FILE: 文件记录顺序损坏".to_string());
        }
    }
    Ok(starts)
}

struct ParsedMobiRecordHeader {
    compression: u16,
    text_length: usize,
    text_record_count: usize,
    record_size: usize,
    encoding: &'static Encoding,
    encoding_name: &'static str,
    first_image: usize,
    mobi_version: u32,
    extra_data_flags: u16,
    fdst_index: u32,
    exth: Exth,
    header_title: String,
}

fn parse_mobi_header_record(bytes: &[u8]) -> Result<ParsedMobiRecordHeader, String> {
    if bytes.len() < 0x70 {
        return Err("MOBI_BAD_FILE: MOBI 文件头不完整".to_string());
    }
    let compression =
        read_u16(bytes, 0).ok_or_else(|| "MOBI_BAD_FILE: 缺少压缩信息".to_string())?;
    let text_length =
        read_u32(bytes, 4).ok_or_else(|| "MOBI_BAD_FILE: 缺少正文长度".to_string())? as usize;
    if text_length > MAX_MOBI_TEXT_BYTES {
        return Err("MOBI_TOO_LARGE: MOBI 解压正文超出安全上限".to_string());
    }
    let text_record_count =
        read_u16(bytes, 8).ok_or_else(|| "MOBI_BAD_FILE: 缺少正文记录数".to_string())? as usize;
    if text_record_count == 0 {
        return Err("MOBI_BAD_FILE: MOBI 正文记录数为零".to_string());
    }
    let record_size = read_u16(bytes, 10)
        .filter(|value| *value > 0)
        .unwrap_or(4096) as usize;
    let encryption =
        read_u16(bytes, 12).ok_or_else(|| "MOBI_BAD_FILE: 缺少加密信息".to_string())?;

    if bytes.get(16..20) != Some(b"MOBI") {
        return Err("MOBI_BAD_FILE: 不是有效的 MOBI / AZW3 格式".to_string());
    }
    if encryption != 0 {
        return Err("MOBI_DRM: 该电子书带有 DRM 加密，暂不支持打开".to_string());
    }
    if compression != 1 && compression != 2 {
        return Err("MOBI_COMPRESSION: 该文件使用 Huffman 压缩，暂不支持".to_string());
    }

    let mobi_length = read_u32(bytes, 20).unwrap_or(0);
    let text_encoding_raw = read_u32(bytes, 28).unwrap_or(0);
    let (encoding, encoding_name) = if text_encoding_raw == 65001 {
        (UTF_8, "utf-8")
    } else {
        (WINDOWS_1252, "windows-1252")
    };
    let mobi_version = read_u32(bytes, 36).unwrap_or(0);
    let first_image = read_u32(bytes, 0x6c).unwrap_or(0) as usize;
    let full_name_offset = read_u32(bytes, 0x54).unwrap_or(0) as usize;
    let full_name_length = (read_u32(bytes, 0x58).unwrap_or(0) as usize).min(MAX_FULL_NAME_BYTES);
    let header_end = 16usize.saturating_add(mobi_length as usize);
    let extra_data_flags = if header_end >= 0xf4 && bytes.len() >= 0xf4 {
        read_u16(bytes, 0xf2).unwrap_or(0)
    } else {
        0
    };
    let fdst_index = if mobi_version >= 8 && header_end >= 0xc4 && bytes.len() >= 0xc4 {
        read_u32(bytes, 0xc0).unwrap_or(NO_RECORD_INDEX)
    } else {
        NO_RECORD_INDEX
    };
    let exth = read_exth(bytes, 0, mobi_length);
    let header_title = if full_name_length > 0 && full_name_offset > 0 {
        full_name_offset
            .checked_add(full_name_length)
            .and_then(|end| bytes.get(full_name_offset..end))
            .map(|value| decode_text(value, encoding))
            .unwrap_or_default()
    } else {
        String::new()
    };

    Ok(ParsedMobiRecordHeader {
        compression,
        text_length,
        text_record_count,
        record_size,
        encoding,
        encoding_name,
        first_image,
        mobi_version,
        extra_data_flags,
        fdst_index,
        exth,
        header_title,
    })
}

fn sniff_image_at_in_file(
    file: &mut File,
    starts: &[u64],
    record_index: usize,
) -> Option<(u64, u64, &'static str)> {
    let from = *starts.get(record_index)?;
    let to = *starts.get(record_index + 1)?;
    if to <= from || to - from < 4 {
        return None;
    }
    let probe_len = ((to - from) as usize).min(12);
    let magic = read_exact_at(file, from, probe_len).ok()?;
    let mime = image_mime(&magic)?;
    Some((from, to, mime))
}

fn read_kf8_flow0_end(file: &mut File, starts: &[u64], fdst_abs_index: usize) -> Option<usize> {
    let rec = read_record_capped(file, starts, fdst_abs_index, 64).ok()?;
    if rec.len() >= 20 && &rec[..4] == b"FDST" {
        let count = read_u32(&rec, 8).unwrap_or(0);
        if count >= 1 {
            let end = read_u32(&rec, 16)? as usize;
            if end > 0 {
                return Some(end);
            }
        }
    }
    None
}

#[derive(Default)]
struct MobiHtmlScanState {
    in_tag: bool,
    tag_buf: Vec<u8>,
    skip_until: Option<&'static str>,
    visible_chars: usize,
    img_refs: usize,
}

impl MobiHtmlScanState {
    fn feed_str(&mut self, text: &str) {
        for ch in text.chars() {
            if self.in_tag {
                if ch == '>' {
                    self.in_tag = false;
                    let tag = String::from_utf8_lossy(&self.tag_buf).to_ascii_lowercase();
                    self.tag_buf.clear();
                    self.handle_tag(tag.trim());
                    if self.visible_chars >= NOVEL_EARLY_EXIT_CHARS {
                        return;
                    }
                } else if self.tag_buf.len() < 512 {
                    let mut encoded = [0u8; 4];
                    self.tag_buf
                        .extend_from_slice(ch.encode_utf8(&mut encoded).as_bytes());
                }
                continue;
            }
            if ch == '<' {
                self.in_tag = true;
                self.tag_buf.clear();
                continue;
            }
            if self.skip_until.is_none() && !ch.is_whitespace() {
                self.visible_chars += 1;
                if self.visible_chars >= NOVEL_EARLY_EXIT_CHARS {
                    return;
                }
            }
        }
    }

    fn handle_tag(&mut self, tag: &str) {
        if let Some(closing) = self.skip_until {
            if let Some(name) = tag.strip_prefix('/') {
                let name = name.split_whitespace().next().unwrap_or("");
                if name == closing {
                    self.skip_until = None;
                }
            }
            return;
        }
        let name = tag
            .trim_end_matches('/')
            .split_whitespace()
            .next()
            .unwrap_or("");
        match name {
            "head" => self.skip_until = Some("head"),
            "style" => self.skip_until = Some("style"),
            "script" => self.skip_until = Some("script"),
            "guide" => self.skip_until = Some("guide"),
            "img" | "image" => {
                if tag.contains("recindex")
                    || tag.contains("mediarecindex")
                    || tag.contains("kindle:embed:")
                {
                    self.img_refs += 1;
                }
            }
            _ => {}
        }
    }
}

fn feed_decoded_scan_chunk(
    state: &mut MobiHtmlScanState,
    encoding: &'static Encoding,
    pending_utf8: &mut Vec<u8>,
    chunk: &[u8],
) {
    if encoding != UTF_8 {
        let (decoded, _) = encoding.decode_without_bom_handling(chunk);
        state.feed_str(&decoded);
        return;
    }

    let combined;
    let slice = if pending_utf8.is_empty() {
        chunk
    } else {
        pending_utf8.extend_from_slice(chunk);
        combined = std::mem::take(pending_utf8);
        combined.as_slice()
    };

    let mut start = 0usize;
    while start < slice.len() {
        match std::str::from_utf8(&slice[start..]) {
            Ok(valid) => {
                state.feed_str(valid);
                break;
            }
            Err(error) => {
                let valid_up_to = error.valid_up_to();
                if valid_up_to > 0 {
                    if let Ok(valid) = std::str::from_utf8(&slice[start..start + valid_up_to]) {
                        state.feed_str(valid);
                    }
                    start += valid_up_to;
                }
                match error.error_len() {
                    Some(bad_len) => start += bad_len,
                    None => {
                        pending_utf8.extend_from_slice(&slice[start..]);
                        break;
                    }
                }
            }
        }
    }
}

pub fn parse_mobi_file_metadata_from_path(
    path: &Path,
    fallback_title: &str,
    cover_max_edge: Option<u32>,
) -> Result<MobiFileMetadata, String> {
    let mut file = File::open(path)
        .map_err(|error| format!("NATIVE_COMMAND_FAILED: 打开 MOBI 文件失败：{error}"))?;
    let file_len = file
        .metadata()
        .map_err(|error| format!("NATIVE_COMMAND_FAILED: 读取 MOBI 大小失败：{error}"))?
        .len();
    let starts = read_pdb_record_starts_from_file(&mut file, file_len)?;
    let record_count = starts.len().saturating_sub(1);

    let rec0 = read_record_capped(&mut file, &starts, 0, MAX_REC0_BYTES)?;
    let base_header = parse_mobi_header_record(&rec0)?;
    let mut header_record_index = 0usize;
    let mut active_header = base_header;
    let base_title = active_header.header_title.clone();
    let base_exth_title = active_header.exth.title.clone();
    let base_cde_type = active_header.exth.cde_type.clone();
    let base_writing_mode = active_header.exth.writing_mode.clone();
    let base_page_progression = active_header.exth.page_progression.clone();
    let base_cover_offset = active_header.exth.cover_offset;
    let first_image = active_header.first_image;

    if active_header.mobi_version < 8 {
        if let Some(boundary) = active_header.exth.kf8_boundary {
            let boundary = boundary as usize;
            if boundary + 1 < record_count {
                let boundary_rec = read_record_capped(&mut file, &starts, boundary, 32)?;
                if boundary_rec.get(0..8) == Some(b"BOUNDARY") {
                    let kf8_rec =
                        read_record_capped(&mut file, &starts, boundary + 1, MAX_REC0_BYTES)?;
                    if kf8_rec.get(16..20) == Some(b"MOBI") {
                        let parsed_kf8 = parse_mobi_header_record(&kf8_rec)?;
                        if parsed_kf8.mobi_version >= 8 {
                            header_record_index = boundary + 1;
                            active_header = parsed_kf8;
                        }
                    }
                }
            }
        }
    }

    // 校验首个正文记录存在且非空，避免截断或空书静默入架。
    let first_text_index = header_record_index + 1;
    let first_text_len = starts
        .get(first_text_index + 1)
        .and_then(|end| {
            starts
                .get(first_text_index)
                .map(|start| end.saturating_sub(*start))
        })
        .unwrap_or(0);
    if first_text_index >= record_count || first_text_len == 0 {
        return Err("MOBI_BAD_FILE: MOBI 正文为空".to_string());
    }

    let is_kf8 = active_header.mobi_version >= 8;
    let cde_type = if !active_header.exth.cde_type.is_empty() {
        active_header.exth.cde_type.clone()
    } else {
        base_cde_type
    };
    let writing_mode = if !active_header.exth.writing_mode.is_empty() {
        active_header.exth.writing_mode.clone()
    } else {
        base_writing_mode
    };
    let page_progression = if !active_header.exth.page_progression.is_empty() {
        active_header.exth.page_progression.clone()
    } else {
        base_page_progression
    };
    let is_rtl = writing_mode == "rtl"
        || writing_mode.ends_with("-rl")
        || page_progression == "rtl"
        || page_progression.ends_with("-rl");
    let reading_direction = if is_rtl { "rtl" } else { "ltr" }.to_string();

    let title = if !active_header.exth.title.trim().is_empty() {
        active_header.exth.title.trim().to_string()
    } else if !base_exth_title.trim().is_empty() {
        base_exth_title.trim().to_string()
    } else if !active_header.header_title.is_empty() {
        active_header.header_title.clone()
    } else if !base_title.is_empty() {
        base_title
    } else {
        fallback_title.to_string()
    };

    // 封面探测：只读 1~2 次 12 字节魔数，不扫描全书图片记录。
    let cover_offset = active_header.exth.cover_offset.or(base_cover_offset);
    let cover_record = cover_offset
        .and_then(|offset| {
            sniff_image_at_in_file(
                &mut file,
                &starts,
                first_image.saturating_add(offset as usize),
            )
        })
        .or_else(|| sniff_image_at_in_file(&mut file, &starts, first_image));

    let (cover_base64, cover_mime, cover_is_thumb) = match cover_record {
        Some((start, end, mime)) if end > start && (end - start) as usize <= MAX_COVER_BYTES => {
            let cover_bytes = read_exact_at(&mut file, start, (end - start) as usize)?;
            match crate::cover_thumb::create_thumbnail(&cover_bytes, cover_max_edge) {
                Ok(thumb) if thumb.changed && thumb.bytes_base64.is_some() => {
                    (thumb.bytes_base64, Some(thumb.mime), true)
                }
                Ok(thumb) => (Some(STANDARD.encode(&cover_bytes)), Some(thumb.mime), true),
                Err(_) => (
                    Some(STANDARD.encode(&cover_bytes)),
                    Some(mime.to_string()),
                    false,
                ),
            }
        }
        _ => (None, None, false),
    };

    // 漫画 vs 小说快速判定。
    let (book_type, page_count, image_count) = if cde_type == "comic" {
        let last_image_record =
            record_count.min(first_image.saturating_add(MAX_IMAGE_SCAN_RECORDS));
        let mut valid_images = 0u32;
        for record_index in first_image..last_image_record {
            if sniff_image_at_in_file(&mut file, &starts, record_index).is_some() {
                valid_images += 1;
            }
        }
        ("manga".to_string(), valid_images.max(1), valid_images)
    } else if record_count.saturating_sub(first_image) < MANGA_MIN_IMAGES {
        ("novel".to_string(), 1, 0)
    } else {
        let scan_limit = if is_kf8 && active_header.fdst_index != NO_RECORD_INDEX {
            read_kf8_flow0_end(
                &mut file,
                &starts,
                header_record_index + active_header.fdst_index as usize,
            )
            .unwrap_or(active_header.text_length)
            .min(active_header.text_length)
        } else {
            active_header.text_length
        };

        let mut scan_state = MobiHtmlScanState::default();
        let mut pending_utf8 = Vec::new();
        let mut produced = 0usize;
        let max_text_rec = active_header
            .text_record_count
            .min(record_count.saturating_sub(first_text_index));
        for offset in 0..max_text_rec {
            if produced >= scan_limit || scan_state.visible_chars >= NOVEL_EARLY_EXIT_CHARS {
                break;
            }
            let rec_index = first_text_index + offset;
            let raw_rec = read_record_capped(&mut file, &starts, rec_index, MAX_REC0_BYTES)?;
            if raw_rec.is_empty() {
                break;
            }
            let stripped = strip_extra_record_data(&raw_rec, active_header.extra_data_flags);
            let want = active_header.record_size.min(scan_limit - produced);
            if want == 0 {
                break;
            }
            let decompressed = if active_header.compression == 1 {
                let slice_len = stripped.len().min(want);
                stripped[..slice_len].to_vec()
            } else {
                decompress_palm_doc(stripped, want)
            };
            produced = produced.saturating_add(decompressed.len());
            feed_decoded_scan_chunk(
                &mut scan_state,
                active_header.encoding,
                &mut pending_utf8,
                &decompressed,
            );
        }

        if scan_state.visible_chars < NOVEL_EARLY_EXIT_CHARS
            && scan_state.img_refs >= MANGA_MIN_IMAGES
        {
            let count = scan_state.img_refs as u32;
            ("manga".to_string(), count.max(1), count)
        } else {
            ("novel".to_string(), 1, 0)
        }
    };

    Ok(MobiFileMetadata {
        title,
        is_kf8,
        book_type,
        page_count,
        cde_type,
        writing_mode,
        page_progression,
        reading_direction,
        compression: active_header.compression,
        encoding: active_header.encoding_name.to_string(),
        image_count,
        cover_base64,
        cover_mime,
        cover_is_thumb,
    })
}

#[tauri::command(async)]
pub async fn parse_mobi_file_metadata(
    app: AppHandle,
    native_path: String,
    fallback_title: String,
    cover_max_edge: Option<u32>,
) -> Result<MobiFileMetadata, String> {
    let fallback = if fallback_title.trim().is_empty() {
        "MOBI".to_string()
    } else {
        fallback_title
    };
    tauri::async_runtime::spawn_blocking(move || {
        let path = resolve_native_source_path(&app, &native_path)?;
        parse_mobi_file_metadata_from_path(&path, &fallback, cover_max_edge)
    })
    .await
    .map_err(|error| format!("NATIVE_COMMAND_FAILED: MOBI 元数据解析任务失败：{error}"))?
}

#[tauri::command(async)]
pub async fn parse_mobi_file_container(
    app: AppHandle,
    native_path: String,
    fallback_title: String,
) -> Result<MobiContainer, String> {
    let fallback = if fallback_title.trim().is_empty() {
        "MOBI".to_string()
    } else {
        fallback_title
    };
    tauri::async_runtime::spawn_blocking(move || {
        let path = resolve_native_source_path(&app, &native_path)?;
        let meta = fs::metadata(&path)
            .map_err(|error| format!("NATIVE_COMMAND_FAILED: 读取 MOBI 大小失败：{error}"))?;
        if meta.len() > MAX_MOBI_BYTES as u64 {
            return Err("MOBI_TOO_LARGE: MOBI 文件过大".to_string());
        }
        let bytes = fs::read(&path)
            .map_err(|error| format!("NATIVE_COMMAND_FAILED: 读取 MOBI 文件失败：{error}"))?;
        if bytes.len() > MAX_MOBI_BYTES {
            return Err("MOBI_TOO_LARGE: MOBI 文件过大".to_string());
        }
        parse_mobi_container_bytes(&bytes, &fallback)
    })
    .await
    .map_err(|error| format!("NATIVE_COMMAND_FAILED: MOBI 解析任务失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_u16(bytes: &mut [u8], offset: usize, value: u16) {
        bytes[offset..offset + 2].copy_from_slice(&value.to_be_bytes());
    }

    fn write_u32(bytes: &mut [u8], offset: usize, value: u32) {
        bytes[offset..offset + 4].copy_from_slice(&value.to_be_bytes());
    }

    fn write_exth(bytes: &mut [u8], base: usize, entries: &[(u32, &[u8])]) {
        let length = 12
            + entries
                .iter()
                .map(|(_, value)| 8 + value.len())
                .sum::<usize>();
        bytes[base..base + 4].copy_from_slice(b"EXTH");
        write_u32(bytes, base + 4, length as u32);
        write_u32(bytes, base + 8, entries.len() as u32);
        let mut offset = base + 12;
        for (id, value) in entries {
            write_u32(bytes, offset, *id);
            write_u32(bytes, offset + 4, (8 + value.len()) as u32);
            bytes[offset + 8..offset + 8 + value.len()].copy_from_slice(value);
            offset += 8 + value.len();
        }
    }

    fn build_mobi(text: &str, title: &str, image: Option<&[u8]>) -> Vec<u8> {
        let text = text.as_bytes();
        let title = title.as_bytes();
        let image = image.unwrap_or(&[]);
        let record_count = if image.is_empty() { 2 } else { 3 };
        let header_size = 78 + record_count * 8 + 2;
        let text_start = header_size + 1024;
        let image_start = text_start + text.len();
        let total = image_start + image.len();
        let mut bytes = vec![0u8; total];

        write_u16(&mut bytes, 76, record_count as u16);
        write_u32(&mut bytes, 78, header_size as u32);
        write_u32(&mut bytes, 86, text_start as u32);
        if !image.is_empty() {
            write_u32(&mut bytes, 94, image_start as u32);
        }

        let rec0 = header_size;
        write_u16(&mut bytes, rec0, 1);
        write_u32(&mut bytes, rec0 + 4, text.len() as u32);
        write_u16(&mut bytes, rec0 + 8, 1);
        write_u16(&mut bytes, rec0 + 10, 4096);
        write_u16(&mut bytes, rec0 + 12, 0);
        bytes[rec0 + 16..rec0 + 20].copy_from_slice(b"MOBI");
        write_u32(&mut bytes, rec0 + 20, 232);
        write_u32(&mut bytes, rec0 + 28, 65001);
        write_u32(&mut bytes, rec0 + 0x54, 700);
        write_u32(&mut bytes, rec0 + 0x58, title.len() as u32);
        write_u32(&mut bytes, rec0 + 0x6c, 2);
        bytes[rec0 + 700..rec0 + 700 + title.len()].copy_from_slice(title);
        bytes[text_start..text_start + text.len()].copy_from_slice(text);
        if !image.is_empty() {
            bytes[image_start..image_start + image.len()].copy_from_slice(image);
        }
        bytes
    }

    #[test]
    fn parses_text_and_title() {
        let text = "<html><body><h1>第一章</h1><p>正文</p></body></html>";
        let bytes = build_mobi(text, "测试 MOBI", None);
        let container = parse_mobi_container_bytes(&bytes, "fallback").unwrap();

        assert_eq!(container.title, "测试 MOBI");
        assert_eq!(container.raw_text, text);
        assert_eq!(container.compression, 1);
        assert_eq!(container.encoding, "utf-8");
        assert!(container.image_records.is_empty());
        assert!(container.cover.is_none());
    }

    #[test]
    fn parses_image_record_and_cover() {
        let image = [0xff, 0xd8, 0xff, 0xd9];
        let bytes = build_mobi(
            "<html><body><img recindex=\"1\"></body></html>",
            "图片 MOBI",
            Some(&image),
        );
        let container = parse_mobi_container_bytes(&bytes, "fallback").unwrap();

        assert_eq!(container.image_records.len(), 1);
        assert_eq!(container.image_records[0].recindex, 1);
        assert_eq!(container.image_records[0].mime, "image/jpeg");
        assert_eq!(
            container.image_records[0].start,
            container.cover.as_ref().unwrap().start
        );
        assert!(container.cover.is_some());
    }

    #[test]
    fn decompresses_palm_doc_literals() {
        let output = decompress_palm_doc(&[3, b'A', b'B', b'C'], 3);
        assert_eq!(output, b"ABC");
    }

    #[test]
    fn parses_compressed_ascii_text_record() {
        let text = "<p>Hello</p>";
        let mut bytes = build_mobi(text, "压缩", None);
        let rec0 = read_u32(&bytes, 78).unwrap() as usize;
        write_u16(&mut bytes, rec0, 2);
        let container = parse_mobi_container_bytes(&bytes, "fallback").unwrap();

        assert_eq!(container.compression, 2);
        assert_eq!(container.raw_text, text);
    }

    #[test]
    fn parses_exth_title_and_comic_metadata() {
        let image = [0xff, 0xd8, 0xff, 0xd9];
        let mut bytes = build_mobi("<p>正文</p>", "头书名", Some(&image));
        let rec0 = read_u32(&bytes, 78).unwrap() as usize;
        write_exth(
            &mut bytes,
            rec0 + 248,
            &[
                (123, b"comic"),
                (525, b"vertical-rl"),
                (527, b"rtl"),
                (503, "EXTH 书名".as_bytes()),
            ],
        );
        let container = parse_mobi_container_bytes(&bytes, "fallback").unwrap();

        assert_eq!(container.title, "EXTH 书名");
        assert_eq!(container.cde_type, "comic");
        assert_eq!(container.writing_mode, "vertical-rl");
        assert_eq!(container.page_progression, "rtl");
        assert_eq!(container.cover.unwrap().mime, "image/jpeg");
    }

    #[test]
    fn rejects_drm_and_unsupported_compression() {
        let mut drm = build_mobi("正文", "书", None);
        let rec0 = read_u32(&drm, 78).unwrap() as usize;
        write_u16(&mut drm, rec0 + 12, 2);
        assert!(parse_mobi_container_bytes(&drm, "fallback")
            .unwrap_err()
            .contains("MOBI_DRM"));

        let mut huffman = build_mobi("正文", "书", None);
        let rec0 = read_u32(&huffman, 78).unwrap() as usize;
        write_u16(&mut huffman, rec0, 17480);
        assert!(parse_mobi_container_bytes(&huffman, "fallback")
            .unwrap_err()
            .contains("MOBI_COMPRESSION"));
    }

    #[test]
    fn command_decodes_base64_payload() {
        let bytes = build_mobi("<p>正文</p>", "命令测试", None);
        let container =
            parse_mobi_container(STANDARD.encode(bytes), "fallback".to_string()).unwrap();
        assert_eq!(container.title, "命令测试");
        assert_eq!(container.raw_text, "<p>正文</p>");
    }

    fn write_temp_file(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    fn build_kf8_or_dual(
        dual: bool,
        html: &str,
        images: &[&[u8]],
        exth_kf8: &[(u32, &[u8])],
    ) -> Vec<u8> {
        let mut records: Vec<Vec<u8>> = Vec::new();
        let html_bytes = html.as_bytes();
        let mobi6_text = b"<p>MOBI6 fallback</p>";
        let header_index;

        if dual {
            records.push(vec![0u8; 1024]); // rec0: base MOBI6
            records.push(mobi6_text.to_vec());
            let boundary_idx = records.len() as u32;
            records.push(b"BOUNDARY".to_vec());
            header_index = records.len();
            records.push(vec![0u8; 1024]); // KF8 header
            records.push(html_bytes.to_vec());
            let first_image = records.len() as u32;
            for img in images {
                records.push(img.to_vec());
            }

            let title = b"Dual Title";
            let kf8_title = b"KF8 Active Title";
            let header_size = 78 + records.len() * 8 + 2;
            let mut offsets = Vec::with_capacity(records.len());
            let mut cursor = header_size;
            for rec in &records {
                offsets.push(cursor);
                cursor += rec.len();
            }
            let mut bytes = vec![0u8; cursor];
            write_u16(&mut bytes, 76, records.len() as u16);
            for (i, off) in offsets.iter().enumerate() {
                write_u32(&mut bytes, 78 + i * 8, *off as u32);
            }

            let rec0 = offsets[0];
            write_u16(&mut bytes, rec0, 1);
            write_u32(&mut bytes, rec0 + 4, mobi6_text.len() as u32);
            write_u16(&mut bytes, rec0 + 8, 1);
            write_u16(&mut bytes, rec0 + 10, 4096);
            bytes[rec0 + 16..rec0 + 20].copy_from_slice(b"MOBI");
            write_u32(&mut bytes, rec0 + 20, 232);
            write_u32(&mut bytes, rec0 + 28, 65001);
            write_u32(&mut bytes, rec0 + 36, 6);
            write_u32(&mut bytes, rec0 + 0x54, 700);
            write_u32(&mut bytes, rec0 + 0x58, title.len() as u32);
            write_u32(&mut bytes, rec0 + 0x6c, first_image);
            bytes[rec0 + 700..rec0 + 700 + title.len()].copy_from_slice(title);
            write_exth(
                &mut bytes,
                rec0 + 248,
                &[(121, &boundary_idx.to_be_bytes())],
            );

            let kf8_rec0 = offsets[header_index];
            write_u16(&mut bytes, kf8_rec0, 1);
            write_u32(&mut bytes, kf8_rec0 + 4, html_bytes.len() as u32);
            write_u16(&mut bytes, kf8_rec0 + 8, 1);
            write_u16(&mut bytes, kf8_rec0 + 10, 4096);
            bytes[kf8_rec0 + 16..kf8_rec0 + 20].copy_from_slice(b"MOBI");
            write_u32(&mut bytes, kf8_rec0 + 20, 260);
            write_u32(&mut bytes, kf8_rec0 + 28, 65001);
            write_u32(&mut bytes, kf8_rec0 + 36, 8);
            write_u32(&mut bytes, kf8_rec0 + 0x54, 700);
            write_u32(&mut bytes, kf8_rec0 + 0x58, kf8_title.len() as u32);
            write_u32(&mut bytes, kf8_rec0 + 0x6c, first_image);
            bytes[kf8_rec0 + 700..kf8_rec0 + 700 + kf8_title.len()].copy_from_slice(kf8_title);
            if !exth_kf8.is_empty() {
                write_exth(&mut bytes, kf8_rec0 + 276, exth_kf8);
            }

            for (i, rec) in records.iter().enumerate() {
                if i != 0 && i != header_index {
                    bytes[offsets[i]..offsets[i] + rec.len()].copy_from_slice(rec);
                }
            }
            bytes
        } else {
            records.push(vec![0u8; 1024]);
            records.push(html_bytes.to_vec());
            let first_image = records.len() as u32;
            for img in images {
                records.push(img.to_vec());
            }
            let title = b"Pure AZW3";
            let header_size = 78 + records.len() * 8 + 2;
            let mut offsets = Vec::with_capacity(records.len());
            let mut cursor = header_size;
            for rec in &records {
                offsets.push(cursor);
                cursor += rec.len();
            }
            let mut bytes = vec![0u8; cursor];
            write_u16(&mut bytes, 76, records.len() as u16);
            for (i, off) in offsets.iter().enumerate() {
                write_u32(&mut bytes, 78 + i * 8, *off as u32);
            }
            let rec0 = offsets[0];
            write_u16(&mut bytes, rec0, 1);
            write_u32(&mut bytes, rec0 + 4, html_bytes.len() as u32);
            write_u16(&mut bytes, rec0 + 8, 1);
            write_u16(&mut bytes, rec0 + 10, 4096);
            bytes[rec0 + 16..rec0 + 20].copy_from_slice(b"MOBI");
            write_u32(&mut bytes, rec0 + 20, 260);
            write_u32(&mut bytes, rec0 + 28, 65001);
            write_u32(&mut bytes, rec0 + 36, 8);
            write_u32(&mut bytes, rec0 + 0x54, 700);
            write_u32(&mut bytes, rec0 + 0x58, title.len() as u32);
            write_u32(&mut bytes, rec0 + 0x6c, first_image);
            bytes[rec0 + 700..rec0 + 700 + title.len()].copy_from_slice(title);
            if !exth_kf8.is_empty() {
                write_exth(&mut bytes, rec0 + 276, exth_kf8);
            }
            for (i, rec) in records.iter().enumerate().skip(1) {
                bytes[offsets[i]..offsets[i] + rec.len()].copy_from_slice(rec);
            }
            bytes
        }
    }

    #[test]
    fn metadata_from_path_handles_novel_manga_kf8_dual_and_thumb() {
        let dir =
            std::env::temp_dir().join(format!("homura_mobi_meta_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        // 生成一张 600x400 的真实 JPEG 封面用于测试缩略图直出
        let img = image::ImageBuffer::from_pixel(600, 400, image::Rgb([40u8, 120u8, 200u8]));
        let mut cover_jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut cover_jpeg, 80)
            .encode_image(&img)
            .unwrap();

        // 1. MOBI6 小说（带真实大图封面缩略图）
        let novel_bytes = build_mobi(
            &format!("<html><body><p>{}</p></body></html>", "正文".repeat(1200)),
            "轻小说标题",
            Some(&cover_jpeg),
        );
        let novel_path = write_temp_file(&dir, "novel.mobi", &novel_bytes);
        let novel_meta =
            parse_mobi_file_metadata_from_path(&novel_path, "fallback", Some(240)).unwrap();
        assert_eq!(novel_meta.title, "轻小说标题");
        assert_eq!(novel_meta.book_type, "novel");
        assert!(!novel_meta.is_kf8);
        assert!(novel_meta.cover_is_thumb);
        assert!(novel_meta.cover_base64.is_some());
        assert_eq!(novel_meta.cover_mime.as_deref(), Some("image/jpeg"));

        // 2. cdeType = comic 漫画
        let small_jpeg = [0xff, 0xd8, 0xff, 0xd9];
        let comic_kf8 = build_kf8_or_dual(
            false,
            "<html><body><img src=\"kindle:embed:0001\"></body></html>",
            &[&small_jpeg, &small_jpeg, &small_jpeg],
            &[(123, b"comic"), (527, b"rtl")],
        );
        let comic_path = write_temp_file(&dir, "comic.azw3", &comic_kf8);
        let comic_meta = parse_mobi_file_metadata_from_path(&comic_path, "fallback", None).unwrap();
        assert_eq!(comic_meta.title, "Pure AZW3");
        assert_eq!(comic_meta.book_type, "manga");
        assert!(comic_meta.is_kf8);
        assert_eq!(comic_meta.page_count, 3);
        assert_eq!(comic_meta.reading_direction, "rtl");

        // 3. 无 cdeType 的纯图漫画（>= 6 张图且无长文）
        let mut pure_img_html = String::from("<html><body>");
        for i in 1..=6 {
            pure_img_html.push_str(&format!("<div><img recindex=\"{i}\"></div>"));
        }
        pure_img_html.push_str("</body></html>");
        let six_images = vec![small_jpeg.as_slice(); 6];
        let no_cde_manga = build_kf8_or_dual(false, &pure_img_html, &six_images, &[]);
        let no_cde_path = write_temp_file(&dir, "pure.azw3", &no_cde_manga);
        let no_cde_meta =
            parse_mobi_file_metadata_from_path(&no_cde_path, "fallback", None).unwrap();
        assert_eq!(no_cde_meta.book_type, "manga");
        assert_eq!(no_cde_meta.page_count, 6);

        // 4. 双头 MOBI + KF8
        let dual_bytes = build_kf8_or_dual(
            true,
            &format!(
                "<html><head><style>body{{color:red}}</style></head><body><p>{}</p></body></html>",
                "文字".repeat(1200)
            ),
            &[&small_jpeg],
            &[(503, "双头书名".as_bytes()), (525, b"vertical-rl")],
        );
        let dual_path = write_temp_file(&dir, "dual.mobi", &dual_bytes);
        let dual_meta = parse_mobi_file_metadata_from_path(&dual_path, "fallback", None).unwrap();
        assert_eq!(dual_meta.title, "双头书名");
        assert!(dual_meta.is_kf8);
        assert_eq!(dual_meta.book_type, "novel");
        assert_eq!(dual_meta.reading_direction, "rtl");

        // 5. DRM 与 Huffman 拒绝
        let mut drm_bytes = novel_bytes.clone();
        let rec0 = read_u32(&drm_bytes, 78).unwrap() as usize;
        write_u16(&mut drm_bytes, rec0 + 12, 2);
        let drm_path = write_temp_file(&dir, "drm.mobi", &drm_bytes);
        assert!(
            parse_mobi_file_metadata_from_path(&drm_path, "fallback", None)
                .unwrap_err()
                .contains("MOBI_DRM")
        );

        let mut huff_bytes = novel_bytes;
        write_u16(&mut huff_bytes, rec0, 17480);
        let huff_path = write_temp_file(&dir, "huff.mobi", &huff_bytes);
        assert!(
            parse_mobi_file_metadata_from_path(&huff_path, "fallback", None)
                .unwrap_err()
                .contains("MOBI_COMPRESSION")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_native_source_path_rejects_traversal_and_outside_files() {
        let root =
            std::env::temp_dir().join(format!("homura_mobi_sec_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let sources = root.join(SOURCE_ROOT);
        fs::create_dir_all(&sources).unwrap();
        fs::write(sources.join("ok.mobi"), b"ok").unwrap();
        fs::write(root.join("outside.mobi"), b"nope").unwrap();

        assert!(resolve_native_source_path_in(&root, "homura-native-sources/ok.mobi").is_ok());
        assert!(
            resolve_native_source_path_in(&root, "homura-native-sources/../outside.mobi")
                .unwrap_err()
                .starts_with("NATIVE_SECURITY_LIMIT")
        );
        assert!(
            resolve_native_source_path_in(&root, &root.join("outside.mobi").to_string_lossy())
                .unwrap_err()
                .starts_with("NATIVE_SECURITY_LIMIT")
        );

        let _ = fs::remove_dir_all(&root);
    }
}
