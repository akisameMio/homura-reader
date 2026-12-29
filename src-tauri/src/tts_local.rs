/* ============================================================================
HOMURA · 桌面端本地离线 TTS 引擎与模型管理（sherpa-onnx C-API）
----------------------------------------------------------------------------
- 仅在桌面端（macOS / Windows / Linux）启用：通过 libloading 按需动态加载
  AppData 中经 SHA-256 校验的 sherpa-onnx v1.12.23 共享库，不随主安装包分发、
  不开放本地 HTTP 端口；
- 支持官方直连与用户配置的 HTTPS 镜像前缀，下载全链路支持取消、100ms 进度节流
  与严格 SHA-256 校验；解压前用 `tar -tvjf` 审计防路径穿越与符号链接攻击；
- 支持通过系统原生文件选择器手动导入离线 `.tar.bz2` 归档，绝不接受前端任意路径；
- 模型与引擎热态常驻内存，闲置超过 5 分钟或应用退出/卸载时主动释放。
========================================================================== */

use crate::tts_local_llama::{
    self, discover_llama_server, discover_qwen3_files, estimate_qwen3_max_frames,
    has_verified_file, llama_runtime_dir, ref_voices_dir, validate_ref_audio_id, LlamaTtsRequest,
    LocalTtsStreamEvent, LLAMA_RUNTIME_SPEC, LLAMA_RUNTIME_VERSION, MAX_GGUF_DOWNLOAD_BYTES,
    MAX_REF_AUDIO_BYTES, MODEL_ID_QWEN3_0_6B_BASE, QWEN3_MMPROJ_SPEC, QWEN3_TALKER_SPEC,
    QWEN3_TOTAL_APPROX_BYTES,
};
#[cfg(desktop)]
use crate::tts_local_llama::LoadedLlamaServer;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::AsyncWriteExt;

pub const RUNTIME_VERSION: &str = "sherpa-onnx-v1.12.23";
pub const MODEL_ID_KOKORO_ZH: &str = "kokoro-zh-v1_1";
pub const MODEL_ID_KOKORO_MULTI: &str = "kokoro-multi-v1_0";
pub const PROGRESS_EVENT: &str = "tts-local-download-progress";

const ROOT_DIR_NAME: &str = "homura-local-tts";
const RUNTIME_DIR_NAME: &str = "runtime";
const MODELS_DIR_NAME: &str = "models";
const DOWNLOADS_DIR_NAME: &str = "downloads";

const EMIT_INTERVAL: Duration = Duration::from_millis(100);
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
const MAX_EXTRACTED_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_TAR_ENTRIES: usize = 8192;
const MAX_REDIRECTS: usize = 6;
#[cfg(desktop)]
const ENGINE_IDLE_TTL: Duration = Duration::from_secs(300);

const ALLOWED_OFFICIAL_HOST_EXACT: &[&str] = &[
    "github.com",
    "huggingface.co",
    "hf.co",
];

const ALLOWED_OFFICIAL_HOST_SUFFIXES: &[&str] = &[
    ".githubusercontent.com",
    ".huggingface.co",
    ".hf.co",
];

struct AssetSpec {
    file_name: &'static str,
    official_url: &'static str,
    sha256: &'static str,
    legacy_sha256s: &'static [&'static str],
    approx_bytes: u64,
    upstream_updated_at: &'static str,
}

impl AssetSpec {
    fn matches_sha256(&self, actual_hex: &str) -> bool {
        actual_hex.eq_ignore_ascii_case(self.sha256)
            || self
                .legacy_sha256s
                .iter()
                .any(|legacy| actual_hex.eq_ignore_ascii_case(legacy))
    }
}

const MODEL_KOKORO_ZH_SPEC: AssetSpec = AssetSpec {
    file_name: "kokoro-int8-multi-lang-v1_1.tar.bz2",
    official_url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_1.tar.bz2",
    sha256: "6ea79a9e7384721688b715d0fd4075a057559ca98e82b17760ead993918c777c",
    // 保留旧版官方归档哈希，兼容缓存镜像及用户已下载的旧离线包手动导入
    legacy_sha256s: &["259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c"],
    approx_bytes: 147_082_503,
    upstream_updated_at: "2026-12-26",
};

const MODEL_KOKORO_MULTI_SPEC: AssetSpec = AssetSpec {
    file_name: "kokoro-int8-multi-lang-v1_0.tar.bz2",
    official_url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2",
    sha256: "986f8279096a8feeba7debbb229c9d878cb52caed46ad53279b2a0557bf121d7",
    legacy_sha256s: &["72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653"],
    approx_bytes: 132_371_493,
    upstream_updated_at: "2026-12-26",
};

#[cfg(target_os = "macos")]
const RUNTIME_SPEC: Option<AssetSpec> = Some(AssetSpec {
    file_name: "sherpa-onnx-v1.12.23-osx-universal2-shared.tar.bz2",
    official_url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.12.23/sherpa-onnx-v1.12.23-osx-universal2-shared.tar.bz2",
    sha256: "396be5ea5bfd22c37f939f94bf3dbfcb5a953aa1cd13b4453c4f799eb128578d",
    legacy_sha256s: &[],
    approx_bytes: 34 * 1024 * 1024,
    upstream_updated_at: "v1.12.23",
});

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const RUNTIME_SPEC: Option<AssetSpec> = Some(AssetSpec {
    file_name: "sherpa-onnx-v1.12.23-win-x64-shared.tar.bz2",
    official_url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.12.23/sherpa-onnx-v1.12.23-win-x64-shared.tar.bz2",
    sha256: "cff9ce91e5dde019d0dd37f7a2fa5b07ded7c920d9c7a78985ca3fa0ede69676",
    legacy_sha256s: &[],
    approx_bytes: 28 * 1024 * 1024,
    upstream_updated_at: "v1.12.23",
});

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const RUNTIME_SPEC: Option<AssetSpec> = Some(AssetSpec {
    file_name: "sherpa-onnx-v1.12.23-linux-x64-shared.tar.bz2",
    official_url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.12.23/sherpa-onnx-v1.12.23-linux-x64-shared.tar.bz2",
    sha256: "db01ace06659c1adb6706c8bf26d2e51d2af20b87a560d1368458bfdbe3989a9",
    legacy_sha256s: &[],
    approx_bytes: 26 * 1024 * 1024,
    upstream_updated_at: "v1.12.23",
});

#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
const RUNTIME_SPEC: Option<AssetSpec> = Some(AssetSpec {
    file_name: "sherpa-onnx-v1.12.23-linux-aarch64-shared-cpu.tar.bz2",
    official_url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.12.23/sherpa-onnx-v1.12.23-linux-aarch64-shared-cpu.tar.bz2",
    sha256: "6cfdc6d905cc2a3d972b433c103c937120f6d555c233f9660b71b63941456311",
    legacy_sha256s: &[],
    approx_bytes: 24 * 1024 * 1024,
    upstream_updated_at: "v1.12.23",
});

#[cfg(not(any(
    target_os = "macos",
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "linux", target_arch = "x86_64"),
    all(target_os = "linux", target_arch = "aarch64"),
)))]
const RUNTIME_SPEC: Option<AssetSpec> = None;

fn model_spec(model_id: &str) -> Result<&'static AssetSpec, String> {
    match model_id {
        MODEL_ID_KOKORO_ZH => Ok(&MODEL_KOKORO_ZH_SPEC),
        MODEL_ID_KOKORO_MULTI => Ok(&MODEL_KOKORO_MULTI_SPEC),
        _ => Err(format!("未知的本地模型标识：{model_id}")),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTtsModelStatus {
    pub id: String,
    pub supported: bool,
    pub runtime_installed: bool,
    pub installed: bool,
    pub size_bytes: u64,
    pub approx_bytes: u64,
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTtsStatus {
    pub supported: bool,
    pub runtime_installed: bool,
    pub runtime_size_bytes: u64,
    pub runtime_approx_bytes: u64,
    pub runtime_version: String,
    pub runtime_file_name: String,
    pub llama_supported: bool,
    pub llama_runtime_installed: bool,
    pub llama_runtime_size_bytes: u64,
    pub llama_runtime_approx_bytes: u64,
    pub llama_runtime_version: String,
    pub llama_runtime_file_name: String,
    pub loaded_model_id: Option<String>,
    pub models: Vec<LocalTtsModelStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTtsRefAudioInfo {
    pub ref_id: String,
    pub file_name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalTtsProgressPayload {
    model_id: String,
    stage: String,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    fraction: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTtsSynthesizeArgs {
    pub model_id: String,
    pub text: String,
    pub speaker_id: Option<i32>,
    pub speed: Option<f32>,
    #[serde(default)]
    pub lang: Option<String>,
    #[serde(default)]
    pub ref_audio_id: Option<String>,
    #[serde(default)]
    pub ref_audio_text: Option<String>,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub priority: Option<String>,
    #[serde(default)]
    pub max_frames: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTtsSynthesizeResponse {
    pub audio_base64: String,
    pub content_type: String,
    pub sample_rate: i32,
}

#[cfg(desktop)]
struct ActiveLlamaSynth {
    request_id: String,
    priority: String,
    task: tauri::async_runtime::JoinHandle<()>,
}

const MAX_CANCELLED_SYNTH_IDS: usize = 64;

#[derive(Default)]
pub struct TtsLocalState {
    active_downloads: Mutex<HashMap<String, Arc<AtomicBool>>>,
    #[cfg(desktop)]
    engine: Mutex<Option<LoadedTtsEngine>>,
    #[cfg(desktop)]
    llama_server: Mutex<Option<LoadedLlamaServer>>,
    #[cfg(desktop)]
    llama_synth_lock: tokio::sync::Mutex<()>,
    #[cfg(desktop)]
    active_llama_synth: Mutex<Option<ActiveLlamaSynth>>,
    #[cfg(desktop)]
    cancelled_synth_ids: Mutex<Vec<String>>,
}

impl TtsLocalState {
    pub fn unload(&self) {
        self.cancel_synth(None);
        #[cfg(desktop)]
        {
            if let Ok(mut guard) = self.engine.lock() {
                *guard = None;
            }
            if let Ok(mut guard) = self.llama_server.lock() {
                *guard = None;
            }
        }
    }

    pub fn cancel_synth(&self, request_id: Option<&str>) {
        #[cfg(not(desktop))]
        {
            let _ = request_id;
        }
        #[cfg(desktop)]
        {
            if let Some(id) = request_id.map(str::trim).filter(|s| !s.is_empty()) {
                self.record_cancelled_id(id);
                if let Ok(mut active) = self.active_llama_synth.lock() {
                    if active.as_ref().is_some_and(|item| item.request_id == id) {
                        if let Some(prev) = active.take() {
                            prev.task.abort();
                        }
                    }
                }
            } else if let Ok(mut active) = self.active_llama_synth.lock() {
                if let Some(prev) = active.take() {
                    self.record_cancelled_id(&prev.request_id);
                    prev.task.abort();
                }
            }
        }
    }

    #[cfg(desktop)]
    fn record_cancelled_id(&self, id: &str) {
        if id.is_empty() {
            return;
        }
        if let Ok(mut list) = self.cancelled_synth_ids.lock() {
            if !list.iter().any(|item| item == id) {
                if list.len() >= MAX_CANCELLED_SYNTH_IDS {
                    list.remove(0);
                }
                list.push(id.to_string());
            }
        }
    }

    #[cfg(desktop)]
    fn take_cancelled_id(&self, id: &str) -> bool {
        if id.is_empty() {
            return false;
        }
        if let Ok(mut list) = self.cancelled_synth_ids.lock() {
            if let Some(pos) = list.iter().position(|item| item == id) {
                list.remove(pos);
                return true;
            }
        }
        false
    }

    #[cfg(desktop)]
    fn preempt_for_high_priority(&self, incoming_id: &str) {
        if let Ok(mut active) = self.active_llama_synth.lock() {
            let should_abort = active
                .as_ref()
                .is_some_and(|item| item.request_id != incoming_id && item.priority != "high");
            if should_abort {
                if let Some(prev) = active.take() {
                    self.record_cancelled_id(&prev.request_id);
                    prev.task.abort();
                }
            }
        }
    }

    #[cfg(desktop)]
    fn clear_active_synth(&self, request_id: &str) {
        if let Ok(mut active) = self.active_llama_synth.lock() {
            if active.as_ref().is_some_and(|item| item.request_id == request_id) {
                if let Some(prev) = active.take() {
                    prev.task.abort();
                }
            }
        }
    }

    #[cfg(desktop)]
    fn loaded_model_id(&self) -> Option<String> {
        if let Ok(mut guard) = self.llama_server.lock() {
            if let Some(server) = guard.as_mut() {
                if !server.is_alive() || server.last_used.elapsed() > ENGINE_IDLE_TTL {
                    *guard = None;
                } else {
                    return Some(server.model_id.clone());
                }
            }
        }
        let mut guard = self.engine.lock().ok()?;
        if let Some(loaded) = guard.as_ref() {
            if loaded.last_used.elapsed() > ENGINE_IDLE_TTL {
                *guard = None;
                return None;
            }
            return Some(loaded.model_id.clone());
        }
        None
    }

    #[cfg(not(desktop))]
    fn loaded_model_id(&self) -> Option<String> {
        None
    }

    fn cancel_all(&self) {
        if let Ok(guard) = self.active_downloads.lock() {
            for flag in guard.values() {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}

fn local_root(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|_| "AppData 目录不可用".to_string())?;
    Ok(base.join(ROOT_DIR_NAME))
}

fn runtime_dir(root: &Path) -> PathBuf {
    root.join(RUNTIME_DIR_NAME).join(RUNTIME_VERSION)
}

fn model_dir(root: &Path, model_id: &str) -> PathBuf {
    root.join(MODELS_DIR_NAME).join(model_id)
}

fn downloads_dir(root: &Path) -> PathBuf {
    root.join(DOWNLOADS_DIR_NAME)
}

fn dir_size_bytes(path: &Path) -> u64 {
    if !path.exists() {
        return 0;
    }
    let mut total = 0u64;
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&p) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            total = total.saturating_add(dir_size_bytes(&p));
        } else {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

/// 校验可选镜像前缀；仅允许无凭据的 HTTPS 地址，拒绝控制字符与路径穿越。
fn validate_mirror_prefix(raw_mirror: &str) -> Result<(String, Url), String> {
    if raw_mirror.chars().any(|c| c.is_control())
        || raw_mirror.contains('\\')
        || raw_mirror.contains("..")
    {
        return Err("镜像地址包含非法字符".into());
    }
    let mirror = Url::parse(raw_mirror)
        .map_err(|_| "镜像地址格式无效，请填写以 https:// 开头的完整前缀".to_string())?;
    if mirror.scheme() != "https"
        || !mirror.username().is_empty()
        || mirror.password().is_some()
        || mirror.query().is_some()
        || mirror.fragment().is_some()
    {
        return Err("镜像地址仅支持无凭据的 https:// 协议前缀".into());
    }
    let normalized = raw_mirror.trim_end_matches('/').to_string();
    Ok((normalized, mirror))
}

fn is_hf_mirror_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    lower == "hf-mirror.com" || lower.ends_with(".hf-mirror.com")
}

/// 校验可选镜像前缀并拼接最终下载地址。
/// - GitHub 源：将 `github_mirror` 作为完整前缀拼接在官方 URL 前；
/// - Hugging Face 源：仅在提供 `hf_mirror` 或 `github_mirror` 为 `hf-mirror.com` 时替换域名，
///   避免把 GitHub 代理错误地拼到 Hugging Face 权重地址上。
fn resolve_download_url(
    official_url: &str,
    github_mirror: Option<&str>,
    hf_mirror: Option<&str>,
) -> Result<Url, String> {
    let official = Url::parse(official_url).map_err(|_| "官方模型地址无效".to_string())?;
    let trimmed_gh = github_mirror.map(str::trim).filter(|s| !s.is_empty());
    let trimmed_hf = hf_mirror.map(str::trim).filter(|s| !s.is_empty());

    if let Some(rest) = official_url.strip_prefix("https://huggingface.co") {
        if let Some(raw_hf) = trimmed_hf {
            let (base, _) = validate_mirror_prefix(raw_hf)?;
            return Url::parse(&format!("{base}{rest}"))
                .map_err(|_| "拼接 Hugging Face 镜像地址失败".to_string());
        }
        if let Some(raw_gh) = trimmed_gh {
            let (base, parsed) = validate_mirror_prefix(raw_gh)?;
            if parsed.host_str().is_some_and(is_hf_mirror_host) {
                return Url::parse(&format!("{base}{rest}"))
                    .map_err(|_| "拼接 Hugging Face 镜像地址失败".to_string());
            }
        }
        return Ok(official);
    }

    let Some(raw_mirror) = trimmed_gh else {
        return Ok(official);
    };
    let (base, _) = validate_mirror_prefix(raw_mirror)?;
    let combined = format!("{base}/{official_url}");
    Url::parse(&combined).map_err(|_| "拼接镜像下载地址失败".to_string())
}

fn is_allowed_mirror_host(host_lower: &str, allowed_raw: &str) -> bool {
    let allowed_lower = allowed_raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if allowed_lower.is_empty() {
        return false;
    }
    if host_lower == allowed_lower {
        return true;
    }
    // 禁止裸标签或 IP 地址做后缀匹配，避免误放行非预期子域
    if !allowed_lower.contains('.') || allowed_lower.parse::<std::net::IpAddr>().is_ok() {
        return false;
    }
    host_lower.ends_with(&format!(".{allowed_lower}"))
}

fn is_allowed_download_redirect(next: &Url, allowed_mirror_hosts: &[String]) -> bool {
    if next.scheme() != "https" || !next.username().is_empty() || next.password().is_some() {
        return false;
    }
    let Some(host) = next.host_str() else {
        return false;
    };
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if allowed_mirror_hosts
        .iter()
        .any(|allowed| is_allowed_mirror_host(&lower, allowed))
    {
        return true;
    }
    if ALLOWED_OFFICIAL_HOST_EXACT.iter().any(|allowed| lower == *allowed) {
        return true;
    }
    ALLOWED_OFFICIAL_HOST_SUFFIXES
        .iter()
        .any(|suffix| lower.ends_with(suffix))
}

fn emit_progress(
    app: &AppHandle,
    model_id: &str,
    stage: &str,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
) {
    let fraction = total_bytes
        .filter(|total| *total > 0)
        .map(|total| (downloaded_bytes as f64 / total as f64).clamp(0.0, 1.0));
    let _ = app.emit(
        PROGRESS_EVENT,
        LocalTtsProgressPayload {
            model_id: model_id.to_string(),
            stage: stage.to_string(),
            downloaded_bytes,
            total_bytes,
            fraction,
        },
    );
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|_| "无法读取归档文件进行校验".to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = std::io::Read::read(&mut file, &mut buf).map_err(|_| "校验归档时读取失败".to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex_lower(&hasher.finalize()))
}

fn verify_file_sha256(
    path: &Path,
    expected_hex: &str,
    legacy_hexes: &[&str],
) -> Result<(), String> {
    let actual = compute_file_sha256(path)?;
    let matches = actual.eq_ignore_ascii_case(expected_hex)
        || legacy_hexes
            .iter()
            .any(|legacy| actual.eq_ignore_ascii_case(legacy));
    if !matches {
        return Err("文件 SHA-256 校验未通过，已自动丢弃损坏或被篡改的归档".into());
    }
    Ok(())
}

fn validate_relative_symlink_target(target: &str) -> Result<(), String> {
    if target.is_empty()
        || target.chars().any(|c| c.is_control())
        || target.contains('\\')
        || target.contains(':')
        || target.starts_with('/')
    {
        return Err("归档包含不安全的符号链接目标".into());
    }
    for comp in Path::new(target).components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("归档包含越界符号链接目标".into());
            }
            _ => {}
        }
    }
    Ok(())
}

/// 审计归档列表输出：拦截硬链接、设备节点、绝对路径、`..`、条目数与总大小超限。
/// 当 `allow_internal_symlinks` 为 true（如 llama.cpp dylib/so 版本链）时，仅放行安全的相对符号链接，
/// 解压后再通过 `canonicalize` 验证真实目标严格落在目标目录之内。
fn validate_tar_listing(listing: &str, allow_internal_symlinks: bool) -> Result<(), String> {
    let mut count = 0usize;
    let mut total_bytes = 0u64;

    for raw_line in listing.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        count += 1;
        if count > MAX_TAR_ENTRIES {
            return Err("归档条目数量超出安全上限".into());
        }

        let Some(first_ch) = line.chars().next() else {
            continue;
        };
        if allow_internal_symlinks && first_ch == 'l' {
            let Some((left, target)) = line.split_once(" -> ") else {
                return Err("归档符号链接条目格式无效".into());
            };
            let left_tokens: Vec<&str> = left.split_whitespace().collect();
            if left_tokens.len() < 2 {
                return Err("归档符号链接目录条目格式无效".into());
            }
            validate_relative_archive_path(left_tokens[left_tokens.len() - 1])?;
            validate_relative_symlink_target(target.trim())?;
            continue;
        }
        if !matches!(first_ch, '-' | 'd') {
            return Err("归档包含不安全的链接或特殊文件条目".into());
        }

        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.len() < 2 {
            return Err("归档目录条目格式无效".into());
        }

        // 常见 BSD/GNU tar 列格式中文件大小是一个纯数字字段（排除首尾路径与时间）
        if first_ch == '-' {
            if let Some(size) = tokens
                .iter()
                .skip(1)
                .take(4)
                .find_map(|tok| tok.parse::<u64>().ok())
            {
                total_bytes = total_bytes.saturating_add(size);
                if total_bytes > MAX_EXTRACTED_BYTES {
                    return Err("归档解压体积超出 1 GiB 安全上限".into());
                }
            }
        }

        // 非符号链接条目禁止含 " -> " 链接声明
        if line.contains(" -> ") {
            return Err("归档包含不安全的链接目标".into());
        }
        let path_part = tokens[tokens.len() - 1];
        validate_relative_archive_path(path_part)?;
    }

    if count == 0 {
        return Err("归档为空".into());
    }
    Ok(())
}

fn validate_relative_archive_path(raw: &str) -> Result<(), String> {
    if raw.is_empty() || raw.contains('\\') || raw.contains('\0') {
        return Err("归档包含非法路径字符".into());
    }
    if raw.starts_with('/') || (raw.len() >= 2 && raw.as_bytes()[1] == b':') {
        return Err("归档包含绝对路径".into());
    }
    for comp in Path::new(raw).components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("归档包含路径穿越条目".into());
            }
            _ => {}
        }
    }
    Ok(())
}

fn validate_extracted_symlinks(
    dir: &Path,
    canon_root: &Path,
    allow_internal_symlinks: bool,
) -> Result<(), String> {
    let entries = std::fs::read_dir(dir).map_err(|_| "检查解压目录失败".to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        let meta = std::fs::symlink_metadata(&path).map_err(|_| "读取解压条目元信息失败".to_string())?;
        if meta.file_type().is_symlink() {
            if !allow_internal_symlinks {
                return Err("解压结果中发现不安全的符号链接".into());
            }
            let raw_target = std::fs::read_link(&path).map_err(|_| "读取符号链接目标失败".to_string())?;
            if raw_target.is_absolute() {
                return Err("解压结果中发现绝对路径符号链接".into());
            }
            let resolved = std::fs::canonicalize(&path)
                .map_err(|_| "解压结果中发现失效或越界符号链接".to_string())?;
            if !resolved.starts_with(canon_root) {
                return Err("解压结果中发现越界符号链接".into());
            }
            continue;
        }
        if meta.is_dir() {
            validate_extracted_symlinks(&path, canon_root, allow_internal_symlinks)?;
        }
    }
    Ok(())
}

fn archive_tar_flags(archive: &Path) -> Result<(&'static str, &'static str), String> {
    let lower = archive
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        Ok(("-tvjf", "-xjf"))
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        Ok(("-tzvf", "-xzf"))
    } else if lower.ends_with(".zip") {
        Ok(("-tvf", "-xf"))
    } else {
        Err("不支持的归档格式（仅支持 .tar.bz2 / .tar.gz / .zip）".into())
    }
}

fn extract_archive_safely(
    archive: &Path,
    dest_dir: &Path,
    allow_internal_symlinks: bool,
) -> Result<(), String> {
    let (list_flag, extract_flag) = archive_tar_flags(archive)?;
    let list_output = std::process::Command::new("tar")
        .arg(list_flag)
        .arg(archive)
        .output()
        .map_err(|err| format!("无法调用系统 tar 工具审计归档：{err}"))?;
    if !list_output.status.success() {
        return Err("归档格式损坏或无法读取".into());
    }
    let listing = String::from_utf8_lossy(&list_output.stdout);
    validate_tar_listing(&listing, allow_internal_symlinks)?;

    let parent = dest_dir
        .parent()
        .ok_or_else(|| "目标安装目录无效".to_string())?;
    std::fs::create_dir_all(parent).map_err(|_| "无法创建本地模型目录".to_string())?;

    let tmp_dir = parent.join(format!(
        ".tmp_{}_{}",
        dest_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("tts"),
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).map_err(|_| "无法创建临时解压目录".to_string())?;

    let extract_status = std::process::Command::new("tar")
        .arg(extract_flag)
        .arg(archive)
        .arg("-C")
        .arg(&tmp_dir)
        .status()
        .map_err(|err| {
            let _ = std::fs::remove_dir_all(&tmp_dir);
            format!("解压归档失败：{err}")
        })?;
    if !extract_status.success() {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return Err("解压归档失败".into());
    }

    let canon_tmp = std::fs::canonicalize(&tmp_dir).map_err(|_| {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        "校验临时解压目录失败".to_string()
    })?;
    if let Err(err) = validate_extracted_symlinks(&tmp_dir, &canon_tmp, allow_internal_symlinks) {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return Err(err);
    }

    let backup_dir = parent.join(format!(
        ".old_{}_{}",
        dest_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("tts"),
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&backup_dir);
    if dest_dir.exists() {
        std::fs::rename(dest_dir, &backup_dir).map_err(|_| {
            let _ = std::fs::remove_dir_all(&tmp_dir);
            "替换旧模型目录失败".to_string()
        })?;
    }
    if let Err(err) = std::fs::rename(&tmp_dir, dest_dir) {
        if backup_dir.exists() {
            let _ = std::fs::rename(&backup_dir, dest_dir);
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return Err(format!("提交解压目录失败：{err}"));
    }
    let _ = std::fs::remove_dir_all(&backup_dir);
    Ok(())
}

/// 若目录下仅有单个子目录则穿透进入，兼容官方归档自带顶层文件夹的结构。
fn resolve_content_root(dir: &Path) -> PathBuf {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return dir.to_path_buf();
    };
    let mut dirs = Vec::new();
    let mut has_files = false;
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            dirs.push(path);
        } else {
            has_files = true;
        }
    }
    if !has_files && dirs.len() == 1 {
        dirs.into_iter().next().unwrap()
    } else {
        dir.to_path_buf()
    }
}

fn find_file_recursive(dir: &Path, matcher: &dyn Fn(&str) -> bool, max_depth: usize) -> Option<PathBuf> {
    if max_depth == 0 {
        return None;
    }
    let entries = std::fs::read_dir(dir).ok()?;
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_file() && matcher(&name) {
            return Some(path);
        } else if path.is_dir() && !name.starts_with('.') {
            subdirs.push(path);
        }
    }
    for sub in subdirs {
        if let Some(found) = find_file_recursive(&sub, matcher, max_depth - 1) {
            return Some(found);
        }
    }
    None
}

fn discover_runtime_library(dir: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
    if !dir.exists() {
        return None;
    }
    let c_api_matcher = |name: &str| {
        #[cfg(target_os = "macos")]
        {
            name == "libsherpa-onnx-c-api.dylib"
        }
        #[cfg(target_os = "windows")]
        {
            name.eq_ignore_ascii_case("sherpa-onnx-c-api.dll")
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            name == "libsherpa-onnx-c-api.so"
        }
    };
    let c_api = find_file_recursive(dir, &c_api_matcher, 4)?;
    let lib_dir = c_api.parent()?;
    let ort_lib = std::fs::read_dir(lib_dir).ok().and_then(|entries| {
        entries.flatten().map(|e| e.path()).find(|p| {
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or_default();
            #[cfg(target_os = "macos")]
            {
                name.starts_with("libonnxruntime.") && name.ends_with(".dylib")
            }
            #[cfg(target_os = "windows")]
            {
                name.eq_ignore_ascii_case("onnxruntime.dll")
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                name.starts_with("libonnxruntime.so")
            }
        })
    });
    Some((c_api, ort_lib))
}

#[derive(Debug, Clone)]
struct KokoroFiles {
    model: PathBuf,
    voices: PathBuf,
    tokens: PathBuf,
    data_dir: PathBuf,
    lexicon: String,
    rule_fsts: String,
}

fn discover_kokoro_files(dir: &Path) -> Option<KokoroFiles> {
    if !dir.exists() {
        return None;
    }
    let base = resolve_content_root(dir);
    let model = ["model.int8.onnx", "model.onnx"]
        .iter()
        .map(|name| base.join(name))
        .find(|p| p.is_file())?;
    let voices = base.join("voices.bin");
    let tokens = base.join("tokens.txt");
    let data_dir = base.join("espeak-ng-data");
    if !voices.is_file() || !tokens.is_file() || !data_dir.is_dir() {
        return None;
    }

    let mut lexicons = Vec::new();
    let mut fsts = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&base) {
        let mut names: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        names.sort();
        for p in names {
            if !p.is_file() {
                continue;
            }
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or_default();
            if name.starts_with("lexicon-") && name.ends_with(".txt") {
                lexicons.push(p.to_string_lossy().to_string());
            } else if name.ends_with(".fst") {
                fsts.push(p.to_string_lossy().to_string());
            }
        }
    }

    Some(KokoroFiles {
        model,
        voices,
        tokens,
        data_dir,
        lexicon: lexicons.join(","),
        rule_fsts: fsts.join(","),
    })
}

fn encode_f32_pcm_to_wav(samples: &[f32], sample_rate: i32) -> Vec<u8> {
    let sr = sample_rate.max(8_000) as u32;
    let num_samples = samples.len() as u32;
    let byte_rate = sr * 2;
    let data_bytes = num_samples * 2;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36u32.saturating_add(data_bytes)).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // mono
    wav.extend_from_slice(&sr.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes()); // block align
    wav.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for &sample in samples {
        let clamped = if sample.is_finite() {
            sample.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let pcm = (clamped * 32767.0).round() as i16;
        wav.extend_from_slice(&pcm.to_le_bytes());
    }
    wav
}

#[allow(clippy::too_many_arguments)]
async fn download_asset_verified(
    app: &AppHandle,
    progress_id: &str,
    dest_file: &Path,
    official_url: &str,
    expected_sha256: &'static str,
    legacy_sha256s: &'static [&'static str],
    approx_bytes: u64,
    max_bytes: u64,
    progress_offset: u64,
    progress_total: Option<u64>,
    github_mirror: Option<&str>,
    hf_mirror: Option<&str>,
    cancelled: &Arc<AtomicBool>,
) -> Result<u64, String> {
    let url = resolve_download_url(official_url, github_mirror, hf_mirror)?;
    let mut allowed_mirror_hosts = Vec::new();
    for raw in [github_mirror, hf_mirror].into_iter().flatten() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(host) = Url::parse(trimmed).ok().and_then(|u| u.host_str().map(str::to_string)) {
            allowed_mirror_hosts.push(host);
        }
    }

    let client = Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= MAX_REDIRECTS {
                return attempt.error("重定向次数过多");
            }
            if !is_allowed_download_redirect(attempt.url(), &allowed_mirror_hosts) {
                return attempt.error("拒绝跳转到非白名单域名");
            }
            attempt.follow()
        }))
        .user_agent(concat!("HOMURA/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| "初始化下载客户端失败".to_string())?;

    if let Some(parent) = dest_file.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|_| "创建下载目录失败".to_string())?;
    }

    let part_file = dest_file.with_extension(format!(
        "{}.part",
        dest_file
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("bin")
    ));
    let _ = tokio::fs::remove_file(&part_file).await;

    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|err| format!("下载失败：{err}"))?;
    if !response.status().is_success() {
        return Err(format!("下载失败（HTTP {}）", response.status().as_u16()));
    }
    let single_total = response.content_length().or(Some(approx_bytes));
    if single_total.is_some_and(|len| len > max_bytes) {
        return Err("下载文件超出安全大小上限".into());
    }
    let reported_total = progress_total.or(single_total);

    let mut file = tokio::fs::File::create(&part_file)
        .await
        .map_err(|_| "创建临时下载文件失败".to_string())?;
    let mut downloaded = 0u64;
    let mut last_emit = Instant::now() - EMIT_INTERVAL;

    loop {
        if cancelled.load(Ordering::Relaxed) {
            drop(file);
            let _ = tokio::fs::remove_file(&part_file).await;
            return Err("CANCELLED".into());
        }
        let chunk = tokio::time::timeout(IDLE_TIMEOUT, response.chunk())
            .await
            .map_err(|_| "下载超时，请检查网络或尝试填写镜像地址".to_string())?
            .map_err(|err| format!("读取下载流失败：{err}"))?;
        let Some(bytes) = chunk else {
            break;
        };
        downloaded = downloaded.saturating_add(bytes.len() as u64);
        if downloaded > max_bytes {
            drop(file);
            let _ = tokio::fs::remove_file(&part_file).await;
            return Err("下载文件超出安全大小上限".into());
        }
        file.write_all(&bytes)
            .await
            .map_err(|_| "写入下载文件失败".to_string())?;
        if last_emit.elapsed() >= EMIT_INTERVAL {
            emit_progress(
                app,
                progress_id,
                "downloading",
                progress_offset.saturating_add(downloaded),
                reported_total,
            );
            last_emit = Instant::now();
        }
    }
    file.flush()
        .await
        .map_err(|_| "刷新下载文件失败".to_string())?;
    drop(file);

    emit_progress(
        app,
        progress_id,
        "verifying",
        progress_offset.saturating_add(downloaded),
        reported_total,
    );
    let verify_path = part_file.clone();
    let verify_res = tauri::async_runtime::spawn_blocking(move || {
        verify_file_sha256(&verify_path, expected_sha256, legacy_sha256s)
    })
    .await
    .map_err(|_| "校验任务异常中止".to_string())?;
    if let Err(err) = verify_res {
        let _ = tokio::fs::remove_file(&part_file).await;
        return Err(err);
    }

    if dest_file.exists() {
        let _ = tokio::fs::remove_file(dest_file).await;
    }
    tokio::fs::rename(&part_file, dest_file).await.map_err(|err| {
        let _ = std::fs::remove_file(&part_file);
        format!("提交下载文件失败：{err}")
    })?;
    Ok(downloaded)
}

/* ----------------------------------------------------------------------------
   sherpa-onnx v1.12.23 C-API 结构体与动态加载封装（仅桌面端编译）
   -------------------------------------------------------------------------- */

#[repr(C)]
struct SherpaOnnxOfflineTtsVitsModelConfig {
    model: *const std::ffi::c_char,
    lexicon: *const std::ffi::c_char,
    tokens: *const std::ffi::c_char,
    data_dir: *const std::ffi::c_char,
    noise_scale: f32,
    noise_scale_w: f32,
    length_scale: f32,
    dict_dir: *const std::ffi::c_char,
}

#[repr(C)]
struct SherpaOnnxOfflineTtsMatchaModelConfig {
    acoustic_model: *const std::ffi::c_char,
    vocoder: *const std::ffi::c_char,
    lexicon: *const std::ffi::c_char,
    tokens: *const std::ffi::c_char,
    data_dir: *const std::ffi::c_char,
    noise_scale: f32,
    length_scale: f32,
    dict_dir: *const std::ffi::c_char,
}

#[repr(C)]
struct SherpaOnnxOfflineTtsKokoroModelConfig {
    model: *const std::ffi::c_char,
    voices: *const std::ffi::c_char,
    tokens: *const std::ffi::c_char,
    data_dir: *const std::ffi::c_char,
    length_scale: f32,
    dict_dir: *const std::ffi::c_char,
    lexicon: *const std::ffi::c_char,
    lang: *const std::ffi::c_char,
}

#[repr(C)]
struct SherpaOnnxOfflineTtsKittenModelConfig {
    model: *const std::ffi::c_char,
    voices: *const std::ffi::c_char,
    tokens: *const std::ffi::c_char,
    data_dir: *const std::ffi::c_char,
    length_scale: f32,
}

#[repr(C)]
struct SherpaOnnxOfflineTtsZipvoiceModelConfig {
    tokens: *const std::ffi::c_char,
    encoder: *const std::ffi::c_char,
    decoder: *const std::ffi::c_char,
    vocoder: *const std::ffi::c_char,
    data_dir: *const std::ffi::c_char,
    lexicon: *const std::ffi::c_char,
    feat_scale: f32,
    t_shift: f32,
    target_rms: f32,
    guidance_scale: f32,
}

#[repr(C)]
struct SherpaOnnxOfflineTtsModelConfig {
    vits: SherpaOnnxOfflineTtsVitsModelConfig,
    num_threads: i32,
    debug: i32,
    provider: *const std::ffi::c_char,
    matcha: SherpaOnnxOfflineTtsMatchaModelConfig,
    kokoro: SherpaOnnxOfflineTtsKokoroModelConfig,
    kitten: SherpaOnnxOfflineTtsKittenModelConfig,
    zipvoice: SherpaOnnxOfflineTtsZipvoiceModelConfig,
}

#[repr(C)]
struct SherpaOnnxOfflineTtsConfig {
    model: SherpaOnnxOfflineTtsModelConfig,
    rule_fsts: *const std::ffi::c_char,
    max_num_sentences: i32,
    rule_fars: *const std::ffi::c_char,
    silence_scale: f32,
}

#[repr(C)]
struct SherpaOnnxGeneratedAudio {
    samples: *const f32,
    n: i32,
    sample_rate: i32,
}

#[cfg(desktop)]
enum SherpaOnnxOfflineTts {}

#[cfg(desktop)]
type CreateOfflineTtsFn =
    unsafe extern "C" fn(*const SherpaOnnxOfflineTtsConfig) -> *const SherpaOnnxOfflineTts;
#[cfg(desktop)]
type DestroyOfflineTtsFn = unsafe extern "C" fn(*const SherpaOnnxOfflineTts);
#[cfg(desktop)]
type GenerateFn = unsafe extern "C" fn(
    *const SherpaOnnxOfflineTts,
    *const std::ffi::c_char,
    i32,
    f32,
) -> *const SherpaOnnxGeneratedAudio;
#[cfg(desktop)]
type DestroyAudioFn = unsafe extern "C" fn(*const SherpaOnnxGeneratedAudio);
#[cfg(desktop)]
type SampleRateFn = unsafe extern "C" fn(*const SherpaOnnxOfflineTts) -> i32;
#[cfg(desktop)]
type NumSpeakersFn = unsafe extern "C" fn(*const SherpaOnnxOfflineTts) -> i32;

#[cfg(desktop)]
struct LoadedTtsEngine {
    model_id: String,
    last_used: Instant,
    tts: *const SherpaOnnxOfflineTts,
    num_speakers: i32,
    destroy_tts: DestroyOfflineTtsFn,
    generate: GenerateFn,
    destroy_audio: DestroyAudioFn,
    _sample_rate: SampleRateFn,
    _c_api_lib: libloading::Library,
    _ort_lib: Option<libloading::Library>,
}

// sherpa-onnx C 句柄在同一时刻只由 TtsLocalState::engine Mutex 独占访问
#[cfg(desktop)]
unsafe impl Send for LoadedTtsEngine {}

#[cfg(desktop)]
impl Drop for LoadedTtsEngine {
    fn drop(&mut self) {
        if !self.tts.is_null() {
            unsafe {
                (self.destroy_tts)(self.tts);
            }
            self.tts = std::ptr::null();
        }
    }
}

#[cfg(desktop)]
impl LoadedTtsEngine {
    fn load(runtime_path: &Path, model_id: &str, files: &KokoroFiles) -> Result<Self, String> {
        use std::ffi::CString;

        let (c_api_path, ort_path) = discover_runtime_library(runtime_path)
            .ok_or_else(|| "未找到 sherpa-onnx 运行时动态库，请先安装离线运行时".to_string())?;

        // 优先预加载同目录 onnxruntime，确保共享库符号解析稳定
        let ort_lib = if let Some(ort) = ort_path {
            #[cfg(all(unix, not(target_os = "macos")))]
            let loaded = unsafe {
                libloading::os::unix::Library::open(
                    Some(&ort),
                    libloading::os::unix::RTLD_NOW | libloading::os::unix::RTLD_GLOBAL,
                )
                .map(libloading::Library::from)
            };
            #[cfg(not(all(unix, not(target_os = "macos"))))]
            let loaded = unsafe { libloading::Library::new(&ort) };
            Some(loaded.map_err(|err| format!("加载 onnxruntime 失败：{err}"))?)
        } else {
            None
        };

        let c_api_lib = unsafe { libloading::Library::new(&c_api_path) }
            .map_err(|err| format!("加载 sherpa-onnx 运行时失败：{err}"))?;

        let (create_tts, destroy_tts, generate, destroy_audio, sample_rate_fn, num_speakers_fn) = unsafe {
            let create: libloading::Symbol<CreateOfflineTtsFn> = c_api_lib
                .get(b"SherpaOnnxCreateOfflineTts\0")
                .map_err(|err| format!("缺失 SherpaOnnxCreateOfflineTts 符号：{err}"))?;
            let destroy: libloading::Symbol<DestroyOfflineTtsFn> = c_api_lib
                .get(b"SherpaOnnxDestroyOfflineTts\0")
                .map_err(|err| format!("缺失 SherpaOnnxDestroyOfflineTts 符号：{err}"))?;
            let gen: libloading::Symbol<GenerateFn> = c_api_lib
                .get(b"SherpaOnnxOfflineTtsGenerate\0")
                .map_err(|err| format!("缺失 SherpaOnnxOfflineTtsGenerate 符号：{err}"))?;
            let free_audio: libloading::Symbol<DestroyAudioFn> = c_api_lib
                .get(b"SherpaOnnxDestroyOfflineTtsGeneratedAudio\0")
                .map_err(|err| format!("缺失 SherpaOnnxDestroyOfflineTtsGeneratedAudio 符号：{err}"))?;
            let sr: libloading::Symbol<SampleRateFn> = c_api_lib
                .get(b"SherpaOnnxOfflineTtsSampleRate\0")
                .map_err(|err| format!("缺失 SherpaOnnxOfflineTtsSampleRate 符号：{err}"))?;
            let nspk: libloading::Symbol<NumSpeakersFn> = c_api_lib
                .get(b"SherpaOnnxOfflineTtsNumSpeakers\0")
                .map_err(|err| format!("缺失 SherpaOnnxOfflineTtsNumSpeakers 符号：{err}"))?;
            (*create, *destroy, *gen, *free_audio, *sr, *nspk)
        };

        let to_c = |s: &str| CString::new(s).map_err(|_| "路径或参数包含非法空字符".to_string());
        let empty = CString::new("").unwrap();
        let provider = to_c("cpu")?;
        let model_c = to_c(&files.model.to_string_lossy())?;
        let voices_c = to_c(&files.voices.to_string_lossy())?;
        let tokens_c = to_c(&files.tokens.to_string_lossy())?;
        let data_dir_c = to_c(&files.data_dir.to_string_lossy())?;
        let lexicon_c = to_c(&files.lexicon)?;
        let rule_fsts_c = to_c(&files.rule_fsts)?;

        let num_threads = std::thread::available_parallelism()
            .map(|n| (n.get().min(4)).max(1) as i32)
            .unwrap_or(2);

        let config = SherpaOnnxOfflineTtsConfig {
            model: SherpaOnnxOfflineTtsModelConfig {
                vits: SherpaOnnxOfflineTtsVitsModelConfig {
                    model: empty.as_ptr(),
                    lexicon: empty.as_ptr(),
                    tokens: empty.as_ptr(),
                    data_dir: empty.as_ptr(),
                    noise_scale: 0.0,
                    noise_scale_w: 0.0,
                    length_scale: 1.0,
                    dict_dir: empty.as_ptr(),
                },
                num_threads,
                debug: 0,
                provider: provider.as_ptr(),
                matcha: SherpaOnnxOfflineTtsMatchaModelConfig {
                    acoustic_model: empty.as_ptr(),
                    vocoder: empty.as_ptr(),
                    lexicon: empty.as_ptr(),
                    tokens: empty.as_ptr(),
                    data_dir: empty.as_ptr(),
                    noise_scale: 0.0,
                    length_scale: 1.0,
                    dict_dir: empty.as_ptr(),
                },
                kokoro: SherpaOnnxOfflineTtsKokoroModelConfig {
                    model: model_c.as_ptr(),
                    voices: voices_c.as_ptr(),
                    tokens: tokens_c.as_ptr(),
                    data_dir: data_dir_c.as_ptr(),
                    length_scale: 1.0,
                    dict_dir: empty.as_ptr(),
                    lexicon: lexicon_c.as_ptr(),
                    lang: empty.as_ptr(),
                },
                kitten: SherpaOnnxOfflineTtsKittenModelConfig {
                    model: empty.as_ptr(),
                    voices: empty.as_ptr(),
                    tokens: empty.as_ptr(),
                    data_dir: empty.as_ptr(),
                    length_scale: 1.0,
                },
                zipvoice: SherpaOnnxOfflineTtsZipvoiceModelConfig {
                    tokens: empty.as_ptr(),
                    encoder: empty.as_ptr(),
                    decoder: empty.as_ptr(),
                    vocoder: empty.as_ptr(),
                    data_dir: empty.as_ptr(),
                    lexicon: empty.as_ptr(),
                    feat_scale: 0.0,
                    t_shift: 0.0,
                    target_rms: 0.0,
                    guidance_scale: 0.0,
                },
            },
            rule_fsts: rule_fsts_c.as_ptr(),
            max_num_sentences: 1,
            rule_fars: empty.as_ptr(),
            silence_scale: 0.2,
        };

        let tts = unsafe { create_tts(&config) };
        if tts.is_null() {
            return Err("初始化 Kokoro 离线语音引擎失败，请确认模型与运行时文件完整".into());
        }
        let num_speakers = unsafe { num_speakers_fn(tts) }.max(1);

        Ok(Self {
            model_id: model_id.to_string(),
            last_used: Instant::now(),
            tts,
            num_speakers,
            destroy_tts,
            generate,
            destroy_audio,
            _sample_rate: sample_rate_fn,
            _c_api_lib: c_api_lib,
            _ort_lib: ort_lib,
        })
    }

    fn synthesize_wav(&mut self, text: &str, speaker_id: i32, speed: f32) -> Result<(Vec<u8>, i32), String> {
        use std::ffi::CString;

        struct AudioGuard {
            ptr: *const SherpaOnnxGeneratedAudio,
            free_fn: DestroyAudioFn,
        }
        impl Drop for AudioGuard {
            fn drop(&mut self) {
                if !self.ptr.is_null() {
                    unsafe { (self.free_fn)(self.ptr) };
                }
            }
        }

        let clean_text = CString::new(text.replace('\0', ""))
            .map_err(|_| "待朗读文本包含非法空字符".to_string())?;
        let sid = speaker_id.clamp(0, self.num_speakers.saturating_sub(1));
        let clamped_speed = speed.clamp(0.5, 3.0);

        let ptr = unsafe { (self.generate)(self.tts, clean_text.as_ptr(), sid, clamped_speed) };
        if ptr.is_null() {
            return Err("本地模型合成返回空结果".into());
        }
        let _guard = AudioGuard {
            ptr,
            free_fn: self.destroy_audio,
        };
        let audio = unsafe { &*ptr };
        if audio.samples.is_null() || audio.n <= 0 {
            return Err("本地模型未生成有效音频采样".into());
        }
        let samples = unsafe { std::slice::from_raw_parts(audio.samples, audio.n as usize) };
        let sr = audio.sample_rate.max(8_000);
        self.last_used = Instant::now();
        Ok((encode_f32_pcm_to_wav(samples, sr), sr))
    }
}

fn is_known_model_id(model_id: &str) -> bool {
    matches!(
        model_id,
        MODEL_ID_KOKORO_ZH | MODEL_ID_KOKORO_MULTI | MODEL_ID_QWEN3_0_6B_BASE
    )
}

fn build_status(root: &Path, loaded_model_id: Option<String>) -> LocalTtsStatus {
    let kokoro_supported = cfg!(desktop) && RUNTIME_SPEC.is_some();
    let rt_dir = runtime_dir(root);
    let runtime_installed = kokoro_supported && discover_runtime_library(&rt_dir).is_some();
    let runtime_size_bytes = if runtime_installed { dir_size_bytes(&rt_dir) } else { 0 };
    let (runtime_approx_bytes, runtime_file_name) = RUNTIME_SPEC
        .map(|s| (s.approx_bytes, s.file_name.to_string()))
        .unwrap_or((0, String::new()));

    let llama_supported = cfg!(desktop) && LLAMA_RUNTIME_SPEC.is_some();
    let llama_rt_dir = llama_runtime_dir(root);
    let llama_runtime_installed = llama_supported && discover_llama_server(&llama_rt_dir).is_some();
    let llama_runtime_size_bytes = if llama_runtime_installed {
        dir_size_bytes(&llama_rt_dir)
    } else {
        0
    };
    let (llama_runtime_approx_bytes, llama_runtime_file_name) = LLAMA_RUNTIME_SPEC
        .as_ref()
        .map(|s| (s.approx_bytes, s.file_name.to_string()))
        .unwrap_or((0, String::new()));

    let mut models: Vec<LocalTtsModelStatus> = [
        (MODEL_ID_KOKORO_ZH, &MODEL_KOKORO_ZH_SPEC),
        (MODEL_ID_KOKORO_MULTI, &MODEL_KOKORO_MULTI_SPEC),
    ]
    .into_iter()
    .map(|(id, spec)| {
        let dir = model_dir(root, id);
        let installed = kokoro_supported && discover_kokoro_files(&dir).is_some();
        let size_bytes = if installed { dir_size_bytes(&dir) } else { 0 };
        LocalTtsModelStatus {
            id: id.to_string(),
            supported: kokoro_supported,
            runtime_installed,
            installed,
            size_bytes,
            approx_bytes: spec.approx_bytes,
            file_name: spec.file_name.to_string(),
        }
    })
    .collect();

    let qwen_dir = model_dir(root, MODEL_ID_QWEN3_0_6B_BASE);
    let qwen_installed = llama_supported && discover_qwen3_files(&qwen_dir).is_some();
    let qwen_size_bytes = if qwen_installed {
        QWEN3_TALKER_SPEC
            .approx_bytes
            .saturating_add(QWEN3_MMPROJ_SPEC.approx_bytes)
    } else {
        0
    };
    models.push(LocalTtsModelStatus {
        id: MODEL_ID_QWEN3_0_6B_BASE.to_string(),
        supported: llama_supported,
        runtime_installed: llama_runtime_installed,
        installed: qwen_installed,
        size_bytes: qwen_size_bytes,
        approx_bytes: QWEN3_TOTAL_APPROX_BYTES,
        file_name: QWEN3_TALKER_SPEC.file_name.to_string(),
    });

    LocalTtsStatus {
        supported: kokoro_supported || llama_supported,
        runtime_installed,
        runtime_size_bytes,
        runtime_approx_bytes,
        runtime_version: RUNTIME_VERSION.to_string(),
        runtime_file_name,
        llama_supported,
        llama_runtime_installed,
        llama_runtime_size_bytes,
        llama_runtime_approx_bytes,
        llama_runtime_version: LLAMA_RUNTIME_VERSION.to_string(),
        llama_runtime_file_name,
        loaded_model_id,
        models,
    }
}

#[tauri::command]
pub async fn tts_local_status(
    app: AppHandle,
    state: State<'_, TtsLocalState>,
) -> Result<LocalTtsStatus, String> {
    let root = local_root(&app)?;
    let loaded = state.loaded_model_id();
    tauri::async_runtime::spawn_blocking(move || build_status(&root, loaded))
        .await
        .map_err(|_| "读取本地模型状态失败".to_string())
}

#[tauri::command]
pub async fn tts_local_install(
    app: AppHandle,
    state: State<'_, TtsLocalState>,
    model_id: String,
    mirror_url: Option<String>,
    hf_mirror_url: Option<String>,
) -> Result<LocalTtsStatus, String> {
    #[cfg(not(desktop))]
    {
        let _ = (app, state, model_id, mirror_url, hf_mirror_url);
        return Err("当前平台暂不支持桌面离线运行时安装".into());
    }
    #[cfg(desktop)]
    {
        if !is_known_model_id(&model_id) {
            return Err(format!("未知的本地模型标识：{model_id}"));
        }
        let root = local_root(&app)?;
        let dl_dir = downloads_dir(&root);

        let cancelled = Arc::new(AtomicBool::new(false));
        {
            let mut active = state
                .active_downloads
                .lock()
                .map_err(|_| "下载状态锁异常".to_string())?;
            if active.contains_key(&model_id) {
                return Err("该模型正在下载安装中".into());
            }
            active.insert(model_id.clone(), cancelled.clone());
        }

        struct DownloadCleanup<'a> {
            state: &'a TtsLocalState,
            model_id: String,
        }
        impl Drop for DownloadCleanup<'_> {
            fn drop(&mut self) {
                if let Ok(mut active) = self.state.active_downloads.lock() {
                    active.remove(&self.model_id);
                }
            }
        }
        let _cleanup = DownloadCleanup {
            state: state.inner(),
            model_id: model_id.clone(),
        };

        if model_id == MODEL_ID_QWEN3_0_6B_BASE {
            let llama_spec = LLAMA_RUNTIME_SPEC
                .as_ref()
                .ok_or_else(|| "当前系统架构暂无预编译 llama.cpp 离线运行时".to_string())?;
            let llama_rt_dest = llama_runtime_dir(&root);
            let qwen_dir = model_dir(&root, MODEL_ID_QWEN3_0_6B_BASE);
            let talker_dest = qwen_dir.join(QWEN3_TALKER_SPEC.file_name);
            let mmproj_dest = qwen_dir.join(QWEN3_MMPROJ_SPEC.file_name);

            let need_rt = discover_llama_server(&llama_rt_dest).is_none();
            let need_talker = !has_verified_file(&talker_dest, QWEN3_TALKER_SPEC.approx_bytes);
            let need_mmproj = !has_verified_file(&mmproj_dest, QWEN3_MMPROJ_SPEC.approx_bytes);

            let total_bytes = (if need_rt { llama_spec.approx_bytes } else { 0 })
                .saturating_add(if need_talker { QWEN3_TALKER_SPEC.approx_bytes } else { 0 })
                .saturating_add(if need_mmproj { QWEN3_MMPROJ_SPEC.approx_bytes } else { 0 });
            let progress_total = (total_bytes > 0).then_some(total_bytes);
            let mut offset = 0u64;

            if need_rt {
                let rt_archive = dl_dir.join(llama_spec.file_name);
                let got = download_asset_verified(
                    &app,
                    &model_id,
                    &rt_archive,
                    llama_spec.official_url,
                    llama_spec.sha256,
                    &[],
                    llama_spec.approx_bytes,
                    MAX_DOWNLOAD_BYTES,
                    offset,
                    progress_total,
                    mirror_url.as_deref(),
                    hf_mirror_url.as_deref(),
                    &cancelled,
                )
                .await?;
                offset = offset.saturating_add(got);
                emit_progress(&app, &model_id, "extracting-runtime", offset, progress_total);
                let archive_clone = rt_archive.clone();
                let dest_clone = llama_rt_dest.clone();
                let extract_res = tauri::async_runtime::spawn_blocking(move || {
                    extract_archive_safely(&archive_clone, &dest_clone, true)
                })
                .await
                .map_err(|_| "解压运行时任务异常中止".to_string())?;
                let _ = tokio::fs::remove_file(&rt_archive).await;
                extract_res?;
                if discover_llama_server(&llama_rt_dest).is_none() {
                    return Err("llama.cpp 运行时解压完成但未找到 llama-server".into());
                }
            }

            if need_talker {
                let got = download_asset_verified(
                    &app,
                    &model_id,
                    &talker_dest,
                    QWEN3_TALKER_SPEC.official_url,
                    QWEN3_TALKER_SPEC.sha256,
                    &[],
                    QWEN3_TALKER_SPEC.approx_bytes,
                    MAX_GGUF_DOWNLOAD_BYTES,
                    offset,
                    progress_total,
                    mirror_url.as_deref(),
                    hf_mirror_url.as_deref(),
                    &cancelled,
                )
                .await?;
                offset = offset.saturating_add(got);
            }

            if need_mmproj {
                let _ = download_asset_verified(
                    &app,
                    &model_id,
                    &mmproj_dest,
                    QWEN3_MMPROJ_SPEC.official_url,
                    QWEN3_MMPROJ_SPEC.sha256,
                    &[],
                    QWEN3_MMPROJ_SPEC.approx_bytes,
                    MAX_GGUF_DOWNLOAD_BYTES,
                    offset,
                    progress_total,
                    mirror_url.as_deref(),
                    hf_mirror_url.as_deref(),
                    &cancelled,
                )
                .await?;
            }

            if discover_qwen3_files(&qwen_dir).is_none() {
                return Err("Qwen3-TTS 权重安装不完整，请重试".into());
            }

            emit_progress(&app, &model_id, "done", 1, Some(1));
            let loaded = state.loaded_model_id();
            return tauri::async_runtime::spawn_blocking(move || build_status(&root, loaded))
                .await
                .map_err(|_| "刷新本地模型状态失败".to_string());
        }

        let rt_spec = RUNTIME_SPEC
            .as_ref()
            .ok_or_else(|| "当前系统架构暂无预编译离线运行时".to_string())?;
        let m_spec = model_spec(&model_id)?;

        let rt_dest = runtime_dir(&root);
        let m_dest = model_dir(&root, &model_id);
        let need_rt = discover_runtime_library(&rt_dest).is_none();
        let need_model = discover_kokoro_files(&m_dest).is_none();
        let total_bytes = (if need_rt { rt_spec.approx_bytes } else { 0 })
            .saturating_add(if need_model { m_spec.approx_bytes } else { 0 });
        let progress_total = (total_bytes > 0).then_some(total_bytes);
        let mut offset = 0u64;

        if need_rt {
            let rt_archive = dl_dir.join(rt_spec.file_name);
            let got = download_asset_verified(
                &app,
                &model_id,
                &rt_archive,
                rt_spec.official_url,
                rt_spec.sha256,
                rt_spec.legacy_sha256s,
                rt_spec.approx_bytes,
                MAX_DOWNLOAD_BYTES,
                offset,
                progress_total,
                mirror_url.as_deref(),
                hf_mirror_url.as_deref(),
                &cancelled,
            )
            .await?;
            offset = offset.saturating_add(got);
            emit_progress(&app, &model_id, "extracting-runtime", offset, progress_total);
            let archive_clone = rt_archive.clone();
            let dest_clone = rt_dest.clone();
            let extract_res = tauri::async_runtime::spawn_blocking(move || {
                extract_archive_safely(&archive_clone, &dest_clone, false)
            })
            .await
            .map_err(|_| "解压运行时任务异常中止".to_string())?;
            let _ = tokio::fs::remove_file(&rt_archive).await;
            extract_res?;
            if discover_runtime_library(&rt_dest).is_none() {
                return Err("运行时解压完成但未找到核心动态库".into());
            }
        }

        if need_model {
            let m_archive = dl_dir.join(m_spec.file_name);
            let got = download_asset_verified(
                &app,
                &model_id,
                &m_archive,
                m_spec.official_url,
                m_spec.sha256,
                m_spec.legacy_sha256s,
                m_spec.approx_bytes,
                MAX_DOWNLOAD_BYTES,
                offset,
                progress_total,
                mirror_url.as_deref(),
                hf_mirror_url.as_deref(),
                &cancelled,
            )
            .await?;
            offset = offset.saturating_add(got);
            emit_progress(&app, &model_id, "extracting", offset, progress_total);
            let archive_clone = m_archive.clone();
            let dest_clone = m_dest.clone();
            let extract_res = tauri::async_runtime::spawn_blocking(move || {
                extract_archive_safely(&archive_clone, &dest_clone, false)
            })
            .await
            .map_err(|_| "解压模型任务异常中止".to_string())?;
            let _ = tokio::fs::remove_file(&m_archive).await;
            extract_res?;
            if discover_kokoro_files(&m_dest).is_none() {
                return Err("模型解压完成但缺少必要权重或词典文件".into());
            }
        }

        emit_progress(&app, &model_id, "done", 1, Some(1));
        let loaded = state.loaded_model_id();
        tauri::async_runtime::spawn_blocking(move || build_status(&root, loaded))
            .await
            .map_err(|_| "刷新本地模型状态失败".to_string())
    }
}

#[tauri::command]
pub async fn tts_local_cancel(
    state: State<'_, TtsLocalState>,
    model_id: Option<String>,
) -> Result<(), String> {
    if let Some(id) = model_id {
        if let Ok(active) = state.active_downloads.lock() {
            if let Some(flag) = active.get(&id) {
                flag.store(true, Ordering::Relaxed);
            }
        }
    } else {
        state.cancel_all();
    }
    Ok(())
}

#[tauri::command]
pub async fn tts_local_uninstall(
    app: AppHandle,
    state: State<'_, TtsLocalState>,
    model_id: String,
) -> Result<LocalTtsStatus, String> {
    if !is_known_model_id(&model_id) {
        return Err(format!("未知的本地模型标识：{model_id}"));
    }
    let root = local_root(&app)?;
    if state.loaded_model_id().as_deref() == Some(model_id.as_str()) {
        state.unload();
    }
    let m_dest = model_dir(&root, &model_id);
    if m_dest.exists() {
        let _ = tokio::fs::remove_dir_all(&m_dest).await;
    }
    let loaded = state.loaded_model_id();
    tauri::async_runtime::spawn_blocking(move || build_status(&root, loaded))
        .await
        .map_err(|_| "刷新本地模型状态失败".to_string())
}

#[cfg(desktop)]
fn copy_file_atomic(src: &Path, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|_| "无法创建本地模型目录".to_string())?;
    }
    let part = dest.with_extension(format!(
        "{}.part",
        dest.extension().and_then(|s| s.to_str()).unwrap_or("bin")
    ));
    let _ = std::fs::remove_file(&part);
    std::fs::copy(src, &part).map_err(|err| format!("复制离线权重失败：{err}"))?;
    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&part, dest).map_err(|err| {
        let _ = std::fs::remove_file(&part);
        format!("提交离线权重失败：{err}")
    })?;
    Ok(())
}

#[cfg(any(desktop, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ImportedAssetKind {
    KokoroRuntime,
    KokoroModel(&'static str),
    LlamaRuntime,
    Qwen3RawWeight {
        model_id: &'static str,
        file_name: &'static str,
    },
}

#[cfg(any(desktop, test))]
impl ImportedAssetKind {
    fn target_id(&self) -> &'static str {
        match self {
            Self::KokoroRuntime => "runtime",
            Self::KokoroModel(model_id) => model_id,
            Self::LlamaRuntime => "llama-runtime",
            Self::Qwen3RawWeight { model_id, .. } => model_id,
        }
    }
}

#[cfg(any(desktop, test))]
fn classify_import_archive_sha256(
    sha: &str,
    target_check: &str,
) -> Result<ImportedAssetKind, String> {
    let matched = if RUNTIME_SPEC.as_ref().is_some_and(|s| s.matches_sha256(sha)) {
        Some(ImportedAssetKind::KokoroRuntime)
    } else if MODEL_KOKORO_ZH_SPEC.matches_sha256(sha) {
        Some(ImportedAssetKind::KokoroModel(MODEL_ID_KOKORO_ZH))
    } else if MODEL_KOKORO_MULTI_SPEC.matches_sha256(sha) {
        Some(ImportedAssetKind::KokoroModel(MODEL_ID_KOKORO_MULTI))
    } else if LLAMA_RUNTIME_SPEC
        .as_ref()
        .is_some_and(|s| sha.eq_ignore_ascii_case(s.sha256))
    {
        Some(ImportedAssetKind::LlamaRuntime)
    } else if sha.eq_ignore_ascii_case(QWEN3_TALKER_SPEC.sha256) {
        Some(ImportedAssetKind::Qwen3RawWeight {
            model_id: MODEL_ID_QWEN3_0_6B_BASE,
            file_name: QWEN3_TALKER_SPEC.file_name,
        })
    } else if sha.eq_ignore_ascii_case(QWEN3_MMPROJ_SPEC.sha256) {
        Some(ImportedAssetKind::Qwen3RawWeight {
            model_id: MODEL_ID_QWEN3_0_6B_BASE,
            file_name: QWEN3_MMPROJ_SPEC.file_name,
        })
    } else {
        None
    };

    let Some(kind) = matched else {
        return Err("文件 SHA-256 与任何受支持的离线运行时或模型都不匹配".into());
    };
    let kind_id = kind.target_id();
    if target_check != "auto" && target_check != kind_id {
        return Err(format!("所选文件属于 {kind_id}，与目标 {target_check} 不匹配"));
    }
    Ok(kind)
}

#[tauri::command]
pub async fn tts_local_import_archive(
    app: AppHandle,
    state: State<'_, TtsLocalState>,
    target_id: String,
) -> Result<LocalTtsStatus, String> {
    #[cfg(not(desktop))]
    {
        let _ = (app, state, target_id);
        return Err("当前平台暂不支持手动导入桌面离线包".into());
    }
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;

        let picked = app
            .dialog()
            .file()
            .add_filter(
                "离线模型或运行时 (*.tar.bz2, *.tar.gz, *.zip, *.gguf)",
                &["bz2", "gz", "zip", "gguf"],
            )
            .blocking_pick_file();
        let Some(file_path) = picked else {
            let root = local_root(&app)?;
            let loaded = state.loaded_model_id();
            return Ok(build_status(&root, loaded));
        };
        let archive_path = file_path
            .into_path()
            .map_err(|_| "所选文件不是有效的本地路径".to_string())?;

        let root = local_root(&app)?;
        emit_progress(&app, &target_id, "verifying", 0, None);
        let root_ret = root.clone();
        let target_check = target_id.clone();

        let matched_model_to_unload = tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>, String> {
            let sha = compute_file_sha256(&archive_path)?;
            let kind = classify_import_archive_sha256(&sha, &target_check)?;

            match kind {
                ImportedAssetKind::Qwen3RawWeight { model_id, file_name } => {
                    let dest = model_dir(&root, model_id).join(file_name);
                    copy_file_atomic(&archive_path, &dest)?;
                    Ok(Some(model_id.to_string()))
                }
                ImportedAssetKind::KokoroRuntime => {
                    let dest = runtime_dir(&root);
                    extract_archive_safely(&archive_path, &dest, false)?;
                    if discover_runtime_library(&dest).is_none() {
                        return Err("导入的运行时归档缺少核心动态库".into());
                    }
                    Ok(None)
                }
                ImportedAssetKind::LlamaRuntime => {
                    let dest = llama_runtime_dir(&root);
                    extract_archive_safely(&archive_path, &dest, true)?;
                    if discover_llama_server(&dest).is_none() {
                        return Err("导入的 llama.cpp 运行时缺少 llama-server".into());
                    }
                    Ok(None)
                }
                ImportedAssetKind::KokoroModel(model_id) => {
                    let dest = model_dir(&root, model_id);
                    extract_archive_safely(&archive_path, &dest, false)?;
                    if discover_kokoro_files(&dest).is_none() {
                        return Err("导入的模型归档缺少必要权重或词典文件".into());
                    }
                    Ok(Some(model_id.to_string()))
                }
            }
        })
        .await
        .map_err(|_| "导入任务异常中止".to_string())??;

        if let Some(mid) = matched_model_to_unload {
            if state.loaded_model_id().as_deref() == Some(mid.as_str()) {
                state.unload();
            }
        }
        emit_progress(&app, &target_id, "done", 1, Some(1));
        let loaded = state.loaded_model_id();
        tauri::async_runtime::spawn_blocking(move || build_status(&root_ret, loaded))
            .await
            .map_err(|_| "刷新本地模型状态失败".to_string())
    }
}

#[tauri::command]
pub async fn tts_local_pick_ref_audio(
    app: AppHandle,
) -> Result<Option<LocalTtsRefAudioInfo>, String> {
    #[cfg(not(desktop))]
    {
        let _ = app;
        return Err("当前平台暂不支持选择本地参考音频".into());
    }
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;

        let picked = app
            .dialog()
            .file()
            .add_filter("参考音频 (*.wav, *.mp3)", &["wav", "mp3"])
            .blocking_pick_file();
        let Some(file_path) = picked else {
            return Ok(None);
        };
        let src_path = file_path
            .into_path()
            .map_err(|_| "所选文件不是有效的本地路径".to_string())?;
        let root = local_root(&app)?;

        let info = tauri::async_runtime::spawn_blocking(move || -> Result<LocalTtsRefAudioInfo, String> {
            let meta = std::fs::metadata(&src_path).map_err(|_| "无法读取参考音频信息".to_string())?;
            if !meta.is_file() || meta.len() == 0 {
                return Err("所选参考音频为空".into());
            }
            if meta.len() > MAX_REF_AUDIO_BYTES {
                return Err("参考音频不能超过 15 MB，建议选取 3–15 秒清晰人声".into());
            }
            let ext = src_path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let safe_ext = match ext.as_str() {
                "wav" => "wav",
                "mp3" => "mp3",
                _ => return Err("参考音频仅支持 WAV 或 MP3 格式".into()),
            };
            let sha = compute_file_sha256(&src_path)?;
            let ref_id = format!("{}.{}", &sha[..16], safe_ext);
            let dest = ref_voices_dir(&root).join(&ref_id);
            copy_file_atomic(&src_path, &dest)?;
            let file_name = src_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&ref_id)
                .to_string();
            Ok(LocalTtsRefAudioInfo {
                ref_id,
                file_name,
                size_bytes: meta.len(),
            })
        })
        .await
        .map_err(|_| "导入参考音频任务异常中止".to_string())??;

        Ok(Some(info))
    }
}

#[cfg(desktop)]
struct ActiveSynthCleanup<'a> {
    state: &'a TtsLocalState,
    request_id: String,
}

#[cfg(desktop)]
impl Drop for ActiveSynthCleanup<'_> {
    fn drop(&mut self) {
        self.state.clear_active_synth(&self.request_id);
    }
}

#[cfg(desktop)]
async fn prepare_qwen3_request(
    app: &AppHandle,
    state: &State<'_, TtsLocalState>,
    args: LocalTtsSynthesizeArgs,
    trimmed_text: String,
    stream: bool,
    response_format: &'static str,
) -> Result<(u16, String, LlamaTtsRequest, String, String), String> {
    let request_id = args
        .request_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("qwen_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)));
    let priority = args
        .priority
        .as_deref()
        .map(str::trim)
        .filter(|s| *s == "prefetch" || *s == "high")
        .unwrap_or("high")
        .to_string();

    let root = local_root(app)?;
    let rt_dest = llama_runtime_dir(&root);
    let m_dest = model_dir(&root, MODEL_ID_QWEN3_0_6B_BASE);
    let files = discover_qwen3_files(&m_dest)
        .ok_or_else(|| "Qwen3-TTS 0.6B 权重尚未安装，请在听书设置中下载安装".to_string())?;
    let server_bin = discover_llama_server(&rt_dest)
        .ok_or_else(|| "llama.cpp 离线运行时尚未安装，请在听书设置中下载安装".to_string())?;

    let speaker_ref_b64 = if let Some(ref_raw) = args.ref_audio_id.as_deref() {
        let trimmed_ref = ref_raw.trim();
        if trimmed_ref.is_empty() {
            None
        } else {
            let valid_id = validate_ref_audio_id(trimmed_ref)?;
            let ref_path = ref_voices_dir(&root).join(&valid_id);
            let meta = tokio::fs::metadata(&ref_path)
                .await
                .map_err(|_| "未找到所选参考音频，请重新选择".to_string())?;
            if meta.len() == 0 || meta.len() > MAX_REF_AUDIO_BYTES {
                return Err("参考音频文件无效或超出 15 MB 限制".into());
            }
            let bytes = tokio::fs::read(&ref_path)
                .await
                .map_err(|_| "读取参考音频失败".to_string())?;
            Some(STANDARD.encode(&bytes))
        }
    } else {
        None
    };

    let speaker_ref_text = speaker_ref_b64.as_ref().and_then(|_| {
        args.ref_audio_text
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
    });

    if state.take_cancelled_id(&request_id) {
        return Err("CANCELLED".into());
    }

    let (port, api_key, need_wait) = {
        let mut server_guard = state
            .llama_server
            .lock()
            .map_err(|_| "Qwen3-TTS 服务锁异常".to_string())?;
        let reusable = server_guard
            .as_mut()
            .is_some_and(|s| s.model_id == args.model_id && s.is_alive());
        if reusable {
            let s = server_guard.as_mut().unwrap();
            s.last_used = Instant::now();
            (s.port, s.api_key.clone(), false)
        } else {
            *server_guard = None;
            let spawned = LoadedLlamaServer::spawn(&server_bin, &args.model_id, &files)?;
            let out = (spawned.port, spawned.api_key.clone(), true);
            *server_guard = Some(spawned);
            out
        }
    };

    if need_wait {
        let app_clone = app.clone();
        let ready = tts_local_llama::poll_server_ready(
            move || {
                let st = app_clone.state::<TtsLocalState>();
                let mut g = st
                    .llama_server
                    .lock()
                    .map_err(|_| "Qwen3-TTS 服务锁异常".to_string())?;
                if let Some(s) = g.as_mut() {
                    if let Some(err) = s.exit_error() {
                        *g = None;
                        return Ok(Some(err));
                    }
                    Ok(None)
                } else {
                    Ok(Some("Qwen3-TTS 服务已被停止".to_string()))
                }
            },
            port,
            &api_key,
        )
        .await;
        if let Err(err) = ready {
            if let Ok(mut g) = state.llama_server.lock() {
                if let Some(s) = g.as_ref() {
                    let tail = s.stderr_snapshot();
                    *g = None;
                    if !tail.is_empty() && !err.contains(&tail) {
                        return Err(format!("{err}：{tail}"));
                    }
                } else {
                    *g = None;
                }
            }
            return Err(err);
        }
    }

    let lang = args
        .lang
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("en")
        .to_string();
    let seed = args.seed.unwrap_or(42);
    let temperature = args.temperature.unwrap_or(0.68).clamp(0.0, 2.0);
    let n_predict = args
        .max_frames
        .map(|v| v.clamp(64, 512))
        .unwrap_or_else(|| estimate_qwen3_max_frames(&trimmed_text));
    // 绝不传递 speed 字段：llama-server 对不支持原生变速的 Qwen3-TTS 会返回 HTTP 400
    let req = LlamaTtsRequest {
        input: trimmed_text,
        lang,
        repeat_penalty: 1.05,
        n_predict,
        response_format,
        stream,
        seed,
        temperature,
        speaker_ref_b64,
        speaker_ref_text,
    };
    Ok((port, api_key, req, request_id, priority))
}

#[cfg(desktop)]
async fn synthesize_qwen3(
    app: &AppHandle,
    state: &State<'_, TtsLocalState>,
    args: LocalTtsSynthesizeArgs,
    trimmed_text: String,
) -> Result<LocalTtsSynthesizeResponse, String> {
    let incoming_id = args
        .request_id
        .as_deref()
        .map(str::trim)
        .unwrap_or_default()
        .to_string();
    let is_high = args.priority.as_deref().unwrap_or("high") != "prefetch";
    if is_high {
        // 高优先级播放请求在等待 -np 1 锁前立即抢占取消正在进行的预缓冲
        state.preempt_for_high_priority(&incoming_id);
    }

    let _guard = state.llama_synth_lock.lock().await;
    if !incoming_id.is_empty() && state.take_cancelled_id(&incoming_id) {
        return Err("CANCELLED".into());
    }
    let (port, api_key, req, request_id, priority) =
        prepare_qwen3_request(app, state, args, trimmed_text, false, "wav").await?;

    let (tx, rx) = tokio::sync::oneshot::channel::<Result<Vec<u8>, String>>();
    let key_clone = api_key.clone();
    let task = tauri::async_runtime::spawn(async move {
        let res = tts_local_llama::synthesize_wav(port, &key_clone, &req).await;
        let _ = tx.send(res);
    });
    if let Ok(mut active) = state.active_llama_synth.lock() {
        if state.take_cancelled_id(&request_id) {
            task.abort();
            return Err("CANCELLED".into());
        }
        *active = Some(ActiveLlamaSynth {
            request_id: request_id.clone(),
            priority,
            task,
        });
    }
    let _cleanup = ActiveSynthCleanup {
        state: state.inner(),
        request_id,
    };

    let wav_bytes = match rx.await {
        Ok(res) => res?,
        Err(_) => return Err("CANCELLED".into()),
    };
    if let Ok(mut g) = state.llama_server.lock() {
        if let Some(s) = g.as_mut() {
            s.last_used = Instant::now();
        }
    }
    Ok(LocalTtsSynthesizeResponse {
        audio_base64: STANDARD.encode(&wav_bytes),
        content_type: "audio/wav".to_string(),
        sample_rate: 24_000,
    })
}

#[tauri::command]
pub async fn tts_local_synthesize_stream(
    app: AppHandle,
    state: State<'_, TtsLocalState>,
    args: LocalTtsSynthesizeArgs,
    on_event: tauri::ipc::Channel<LocalTtsStreamEvent>,
) -> Result<(), String> {
    #[cfg(not(desktop))]
    {
        let _ = (app, state, args, on_event);
        return Err("当前平台暂不支持桌面离线流式推理引擎".into());
    }
    #[cfg(desktop)]
    {
        let trimmed = args.text.trim().to_string();
        if trimmed.is_empty() {
            return Err("待合成文本为空".into());
        }
        if args.model_id != MODEL_ID_QWEN3_0_6B_BASE {
            return Err("当前模型暂不支持原生流式合成".into());
        }
        let incoming_id = args
            .request_id
            .as_deref()
            .map(str::trim)
            .unwrap_or_default()
            .to_string();
        if args.priority.as_deref().unwrap_or("high") != "prefetch" {
            state.preempt_for_high_priority(&incoming_id);
        }

        let _guard = state.llama_synth_lock.lock().await;
        if !incoming_id.is_empty() && state.take_cancelled_id(&incoming_id) {
            return Err("CANCELLED".into());
        }
        let (port, api_key, req, request_id, priority) =
            prepare_qwen3_request(&app, &state, args, trimmed, true, "pcm16").await?;

        let (tx, rx) = tokio::sync::oneshot::channel::<Result<i32, String>>();
        let key_clone = api_key.clone();
        let task = tauri::async_runtime::spawn(async move {
            let res = tts_local_llama::synthesize_pcm16_stream(
                port,
                &key_clone,
                &req,
                |bytes, sample_rate| {
                    on_event
                        .send(LocalTtsStreamEvent::Chunk {
                            pcm16_base64: STANDARD.encode(bytes),
                            sample_rate,
                        })
                        .map_err(|_| "CANCELLED".to_string())
                },
            )
            .await;
            if let Ok(sr) = res {
                let _ = on_event.send(LocalTtsStreamEvent::Done { sample_rate: sr });
            }
            let _ = tx.send(res);
        });
        if let Ok(mut active) = state.active_llama_synth.lock() {
            if state.take_cancelled_id(&request_id) {
                task.abort();
                return Err("CANCELLED".into());
            }
            *active = Some(ActiveLlamaSynth {
                request_id: request_id.clone(),
                priority,
                task,
            });
        }
        let _cleanup = ActiveSynthCleanup {
            state: state.inner(),
            request_id,
        };

        match rx.await {
            Ok(Ok(_sr)) => {
                if let Ok(mut g) = state.llama_server.lock() {
                    if let Some(s) = g.as_mut() {
                        s.last_used = Instant::now();
                    }
                }
                Ok(())
            }
            Ok(Err(err)) => Err(err),
            Err(_) => Err("CANCELLED".into()),
        }
    }
}

#[tauri::command]
pub async fn tts_local_cancel_synth(
    state: State<'_, TtsLocalState>,
    request_id: Option<String>,
) -> Result<(), String> {
    state.cancel_synth(request_id.as_deref());
    Ok(())
}

#[tauri::command]
pub async fn tts_local_synthesize(
    app: AppHandle,
    state: State<'_, TtsLocalState>,
    args: LocalTtsSynthesizeArgs,
) -> Result<LocalTtsSynthesizeResponse, String> {
    #[cfg(not(desktop))]
    {
        let _ = (app, state, args);
        return Err("当前平台暂不支持桌面离线推理引擎".into());
    }
    #[cfg(desktop)]
    {
        let trimmed = args.text.trim().to_string();
        if trimmed.is_empty() {
            return Err("待合成文本为空".into());
        }
        if args.model_id == MODEL_ID_QWEN3_0_6B_BASE {
            return synthesize_qwen3(&app, &state, args, trimmed).await;
        }
        let _ = model_spec(&args.model_id)?;
        let root = local_root(&app)?;
        let rt_dest = runtime_dir(&root);
        let m_dest = model_dir(&root, &args.model_id);
        let files = discover_kokoro_files(&m_dest)
            .ok_or_else(|| "所选 Kokoro 离线模型尚未安装，请在听书设置中下载安装".to_string())?;
        if discover_runtime_library(&rt_dest).is_none() {
            return Err("sherpa-onnx 离线运行时尚未安装，请在听书设置中下载安装".into());
        }

        let model_id = args.model_id;
        let speaker_id = args.speaker_id.unwrap_or(0);
        let speed = args.speed.unwrap_or(1.0);
        let app_handle = app.clone();
        let (wav_bytes, sample_rate) = tauri::async_runtime::spawn_blocking(move || {
            let state = app_handle.state::<TtsLocalState>();
            let mut guard = state
                .engine
                .lock()
                .map_err(|_| "离线语音引擎锁异常".to_string())?;

            let need_reload = guard
                .as_ref()
                .is_none_or(|loaded| loaded.model_id != model_id);
            if need_reload {
                *guard = None;
                let loaded = LoadedTtsEngine::load(&rt_dest, &model_id, &files)?;
                *guard = Some(loaded);
            }
            let engine = guard
                .as_mut()
                .ok_or_else(|| "离线语音引擎尚未就绪".to_string())?;
            engine.synthesize_wav(&trimmed, speaker_id, speed)
        })
        .await
        .map_err(|_| "离线推理任务异常中止".to_string())??;

        Ok(LocalTtsSynthesizeResponse {
            audio_base64: STANDARD.encode(&wav_bytes),
            content_type: "audio/wav".to_string(),
            sample_rate,
        })
    }
}

#[tauri::command]
pub async fn tts_local_unload(state: State<'_, TtsLocalState>) -> Result<(), String> {
    state.unload();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_f32_pcm_to_valid_wav_header() {
        let wav = encode_f32_pcm_to_wav(&[0.0, 0.5, -1.5, f32::NAN], 24_000);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(wav.len(), 44 + 8);
        let sr = u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]);
        assert_eq!(sr, 24_000);
        // -1.5 被安全夹紧到 -1.0 -> -32767，NaN 归零
        let clamped_neg = i16::from_le_bytes([wav[48], wav[49]]);
        let nan_sample = i16::from_le_bytes([wav[50], wav[51]]);
        assert_eq!(clamped_neg, -32767);
        assert_eq!(nan_sample, 0);
    }

    #[test]
    fn validates_mirror_url_strictly() {
        let gh_official = MODEL_KOKORO_ZH_SPEC.official_url;
        assert_eq!(
            resolve_download_url(gh_official, None, None).unwrap().as_str(),
            gh_official
        );
        assert_eq!(
            resolve_download_url(gh_official, Some("https://gh-proxy.com"), None)
                .unwrap()
                .as_str(),
            format!("https://gh-proxy.com/{gh_official}")
        );
        assert!(resolve_download_url(gh_official, Some("http://insecure.example"), None).is_err());
        assert!(resolve_download_url(gh_official, Some("https://user:pass@proxy.example"), None).is_err());
        assert!(resolve_download_url(gh_official, Some("https://proxy.example/../evil"), None).is_err());

        let hf_official = QWEN3_TALKER_SPEC.official_url;
        // 不能把 GitHub 代理前缀误拼到 Hugging Face 权重地址上
        assert_eq!(
            resolve_download_url(hf_official, Some("https://gh-proxy.com"), None)
                .unwrap()
                .as_str(),
            hf_official
        );
        assert_eq!(
            resolve_download_url(hf_official, None, Some("https://hf-mirror.com"))
                .unwrap()
                .as_str(),
            hf_official.replace("https://huggingface.co", "https://hf-mirror.com")
        );
        assert_eq!(
            resolve_download_url(hf_official, Some("https://hf-mirror.com"), None)
                .unwrap()
                .as_str(),
            hf_official.replace("https://huggingface.co", "https://hf-mirror.com")
        );
        assert!(resolve_download_url(hf_official, None, Some("http://hf-mirror.com")).is_err());
    }

    #[test]
    fn validates_redirect_host_allowlist() {
        assert!(is_allowed_download_redirect(
            &Url::parse("https://us.aws.cdn.hf.co/file").unwrap(),
            &[]
        ));
        assert!(is_allowed_download_redirect(
            &Url::parse("https://cdn-lfs.huggingface.co/file").unwrap(),
            &[]
        ));
        assert!(is_allowed_download_redirect(
            &Url::parse("https://objects.githubusercontent.com/file").unwrap(),
            &[]
        ));
        assert!(!is_allowed_download_redirect(
            &Url::parse("https://evilhf.co/file").unwrap(),
            &[]
        ));
        assert!(!is_allowed_download_redirect(
            &Url::parse("http://huggingface.co/file").unwrap(),
            &[]
        ));
    }

    #[test]
    fn allows_mirror_subdomains_without_suffix_spoofing() {
        let mirrors = vec!["hf-mirror.com".to_string()];
        assert!(is_allowed_download_redirect(
            &Url::parse("https://hf-mirror.com/file").unwrap(),
            &mirrors
        ));
        assert!(is_allowed_download_redirect(
            &Url::parse("https://cdn-lfs.hf-mirror.com/file").unwrap(),
            &mirrors
        ));
        assert!(is_allowed_download_redirect(
            &Url::parse("https://cas-bridge.xethub.hf-mirror.com/file").unwrap(),
            &mirrors
        ));
        assert!(!is_allowed_download_redirect(
            &Url::parse("https://evilhf-mirror.com/file").unwrap(),
            &mirrors
        ));
        assert!(!is_allowed_download_redirect(
            &Url::parse("https://hf-mirror.com.evil.example/file").unwrap(),
            &mirrors
        ));
        assert!(!is_allowed_download_redirect(
            &Url::parse("http://cdn-lfs.hf-mirror.com/file").unwrap(),
            &mirrors
        ));
        assert!(!is_allowed_download_redirect(
            &Url::parse("https://user:pass@cdn-lfs.hf-mirror.com/file").unwrap(),
            &mirrors
        ));
    }

    #[test]
    fn audits_tar_listing_and_blocks_traversal_or_links() {
        let ok_listing = "\
drwxr-xr-x 0 user group 0 Dec 25 10:00 kokoro-int8-multi-lang-v1_1/
-rw-r--r-- 0 user group 1024 Dec 25 10:00 kokoro-int8-multi-lang-v1_1/model.int8.onnx
-rw-r--r-- 0 user group 512 Dec 25 10:00 kokoro-int8-multi-lang-v1_1/tokens.txt
";
        assert!(validate_tar_listing(ok_listing, false).is_ok());

        let symlink_listing = "lrwxr-xr-x 0 user group 0 Dec 25 10:00 a/libfoo.dylib -> libfoo.1.dylib\n";
        assert!(validate_tar_listing(symlink_listing, false).is_err());
        assert!(validate_tar_listing(symlink_listing, true).is_ok());

        let abs_symlink = "lrwxr-xr-x 0 user group 0 Dec 25 10:00 a/b -> /etc/passwd\n";
        assert!(validate_tar_listing(abs_symlink, true).is_err());

        let escape_symlink = "lrwxr-xr-x 0 user group 0 Dec 25 10:00 a/b -> ../../etc/passwd\n";
        assert!(validate_tar_listing(escape_symlink, true).is_err());

        let traversal_listing = "-rw-r--r-- 0 user group 10 Dec 25 10:00 ../evil.so\n";
        assert!(validate_tar_listing(traversal_listing, false).is_err());

        let abs_listing = "-rw-r--r-- 0 user group 10 Dec 25 10:00 /tmp/evil.so\n";
        assert!(validate_tar_listing(abs_listing, false).is_err());
    }

    #[test]
    fn discovers_kokoro_files_inside_single_top_dir() {
        let temp = std::env::temp_dir().join(format!("homura_kokoro_discover_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&temp);
        let nested = temp.join("kokoro-int8-multi-lang-v1_1");
        std::fs::create_dir_all(nested.join("espeak-ng-data")).unwrap();
        std::fs::write(nested.join("model.int8.onnx"), b"m").unwrap();
        std::fs::write(nested.join("voices.bin"), b"v").unwrap();
        std::fs::write(nested.join("tokens.txt"), b"t").unwrap();
        std::fs::write(nested.join("lexicon-zh.txt"), b"l").unwrap();
        std::fs::write(nested.join("date-zh.fst"), b"f").unwrap();

        let found = discover_kokoro_files(&temp).expect("should discover kokoro files");
        assert!(found.model.ends_with("model.int8.onnx"));
        assert!(found.lexicon.contains("lexicon-zh.txt"));
        assert!(found.rule_fsts.contains("date-zh.fst"));

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn checks_sherpa_c_abi_struct_layout_non_zero() {
        assert_eq!(std::mem::size_of::<SherpaOnnxGeneratedAudio>(), 16);
        assert!(std::mem::size_of::<SherpaOnnxOfflineTtsKokoroModelConfig>() >= 64);
        assert!(std::mem::size_of::<SherpaOnnxOfflineTtsConfig>() > std::mem::size_of::<SherpaOnnxOfflineTtsModelConfig>());
    }

    #[test]
    fn tracks_cancelled_synth_ids_and_preemption() {
        let state = TtsLocalState::default();
        state.cancel_synth(Some("req_a"));
        #[cfg(desktop)]
        {
            assert!(state.take_cancelled_id("req_a"));
            assert!(!state.take_cancelled_id("req_a"));
        }
        // 超过上限时按 FIFO 淘汰旧记录，避免无界增长
        for i in 0..(MAX_CANCELLED_SYNTH_IDS + 5) {
            state.cancel_synth(Some(&format!("req_{i}")));
        }
        #[cfg(desktop)]
        {
            assert!(!state.take_cancelled_id("req_0"));
            assert!(state.take_cancelled_id(&format!("req_{}", MAX_CANCELLED_SYNTH_IDS + 4)));
        }
    }

    #[test]
    fn kokoro_specs_pin_current_upstream_sha256_size_and_legacy_fallback() {
        assert_eq!(
            MODEL_KOKORO_ZH_SPEC.sha256,
            "6ea79a9e7384721688b715d0fd4075a057559ca98e82b17760ead993918c777c"
        );
        assert_eq!(MODEL_KOKORO_ZH_SPEC.approx_bytes, 147_082_503);
        assert_eq!(MODEL_KOKORO_ZH_SPEC.upstream_updated_at, "2026-12-26");
        assert!(MODEL_KOKORO_ZH_SPEC
            .matches_sha256("6ea79a9e7384721688b715d0fd4075a057559ca98e82b17760ead993918c777c"));
        assert!(MODEL_KOKORO_ZH_SPEC
            .matches_sha256("6EA79A9E7384721688B715D0FD4075A057559CA98E82B17760EAD993918C777C"));
        assert!(MODEL_KOKORO_ZH_SPEC
            .matches_sha256("259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c"));
        assert!(!MODEL_KOKORO_ZH_SPEC
            .matches_sha256("0000000000000000000000000000000000000000000000000000000000000000"));

        assert_eq!(
            MODEL_KOKORO_MULTI_SPEC.sha256,
            "986f8279096a8feeba7debbb229c9d878cb52caed46ad53279b2a0557bf121d7"
        );
        assert_eq!(MODEL_KOKORO_MULTI_SPEC.approx_bytes, 132_371_493);
        assert_eq!(MODEL_KOKORO_MULTI_SPEC.upstream_updated_at, "2026-12-26");
        assert!(MODEL_KOKORO_MULTI_SPEC
            .matches_sha256("986f8279096a8feeba7debbb229c9d878cb52caed46ad53279b2a0557bf121d7"));
        assert!(MODEL_KOKORO_MULTI_SPEC
            .matches_sha256("72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653"));
        assert!(!MODEL_KOKORO_MULTI_SPEC
            .matches_sha256("0000000000000000000000000000000000000000000000000000000000000000"));
    }

    #[test]
    fn verifies_file_sha256_accepts_primary_or_legacy_and_rejects_mismatch() {
        let temp = std::env::temp_dir().join(format!(
            "homura_sha256_verify_{}",
            std::process::id()
        ));
        std::fs::write(&temp, b"abc").unwrap();
        let known_abc_sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

        assert!(verify_file_sha256(&temp, known_abc_sha, &[]).is_ok());
        assert!(verify_file_sha256(&temp, &known_abc_sha.to_ascii_uppercase(), &[]).is_ok());
        assert!(verify_file_sha256(
            &temp,
            "0000000000000000000000000000000000000000000000000000000000000000",
            &[known_abc_sha]
        )
        .is_ok());
        assert!(verify_file_sha256(
            &temp,
            "0000000000000000000000000000000000000000000000000000000000000000",
            &["1111111111111111111111111111111111111111111111111111111111111111"]
        )
        .is_err());

        let _ = std::fs::remove_file(&temp);
    }

    #[test]
    fn classifies_import_archive_sha256_for_current_legacy_and_mismatched_targets() {
        assert_eq!(
            classify_import_archive_sha256(MODEL_KOKORO_ZH_SPEC.sha256, "auto"),
            Ok(ImportedAssetKind::KokoroModel(MODEL_ID_KOKORO_ZH))
        );
        assert_eq!(
            classify_import_archive_sha256(
                "259C9C8BC906D6078E4E0570421885DABB68B539C2F970FCBB890A58EEAF3E9C",
                MODEL_ID_KOKORO_ZH
            ),
            Ok(ImportedAssetKind::KokoroModel(MODEL_ID_KOKORO_ZH))
        );
        assert_eq!(
            classify_import_archive_sha256(MODEL_KOKORO_MULTI_SPEC.sha256, "auto"),
            Ok(ImportedAssetKind::KokoroModel(MODEL_ID_KOKORO_MULTI))
        );
        assert_eq!(
            classify_import_archive_sha256(
                "72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653",
                MODEL_ID_KOKORO_MULTI
            ),
            Ok(ImportedAssetKind::KokoroModel(MODEL_ID_KOKORO_MULTI))
        );
        let mismatch = classify_import_archive_sha256(
            MODEL_KOKORO_ZH_SPEC.sha256,
            MODEL_ID_KOKORO_MULTI,
        )
        .unwrap_err();
        assert!(mismatch.contains("kokoro-zh-v1_1"));
        assert!(mismatch.contains("kokoro-multi-v1_0"));

        let unknown = classify_import_archive_sha256("deadbeef", "auto").unwrap_err();
        assert!(unknown.contains("SHA-256"));
    }
}
