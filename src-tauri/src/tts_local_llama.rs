/* ============================================================================
HOMURA · 桌面端本地离线 TTS（Qwen3-TTS 0.6B · llama.cpp b13710 Sidecar）
----------------------------------------------------------------------------
- 仅在受支持的桌面架构启用（macOS Apple Silicon Metal / Windows x64·arm64 /
  Linux x64·arm64）；按需下载经 SHA-256 校验的 llama.cpp b13710 官方预编译
  运行库与 Qwen3-TTS-12Hz-0.6B-Base GGUF（talker Q4_K_M + mmproj bf16）；
- Sidecar 子进程仅监听 127.0.0.1 随机空闲端口，通过环境变量 LLAMA_API_KEY
  注入每会话随机 256-bit Bearer 令牌，禁用 WebUI、启用 300s 闲置卸载，
  Drop 时强制回收子进程防止孤儿进程；
- 本地 HTTP 请求显式 `.no_proxy()` 绕过系统代理，确保离线环境可用。
========================================================================== */

use reqwest::Client;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[cfg(desktop)]
use std::sync::{Arc, Mutex};

pub const LLAMA_RUNTIME_VERSION: &str = "llama-cpp-b13710";
pub const MODEL_ID_QWEN3_0_6B_BASE: &str = "qwen3-tts-0_6b-base";
pub const MAX_REF_AUDIO_BYTES: u64 = 15 * 1024 * 1024;
pub const MAX_GGUF_DOWNLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub const MAX_LLAMA_RESPONSE_BYTES: usize = 25 * 1024 * 1024;

const RUNTIME_DIR_NAME: &str = "runtime";
const REF_VOICES_DIR_NAME: &str = "ref-voices";

#[cfg(desktop)]
const SERVER_STARTUP_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(desktop)]
const SERVER_HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(200);
#[cfg(desktop)]
const SERVER_SYNTH_TIMEOUT: Duration = Duration::from_secs(180);
#[cfg(desktop)]
const STDERR_TAIL_MAX_BYTES: usize = 2048;

pub struct LlamaAssetSpec {
    pub file_name: &'static str,
    pub official_url: &'static str,
    pub sha256: &'static str,
    pub approx_bytes: u64,
}

// 固定到上游不可变 commit efeebc21（2026-12-18），避免 main 分支更新后导致 SHA-256 校验失效
pub const QWEN3_TALKER_SPEC: LlamaAssetSpec = LlamaAssetSpec {
    file_name: "Qwen3-TTS-12Hz-0.6B-Base-Q4_K_M.gguf",
    official_url: "https://huggingface.co/super-libre/Qwen3-TTS-12Hz-0.6B-Base-GGUF/resolve/efeebc21542e1248b991b9716b91a5be228301df/Qwen3-TTS-12Hz-0.6B-Base-Q4_K_M.gguf",
    sha256: "f1767a8cb39928cc3012cfebd92ee2501b071a5aeaeae11903774d81aa331480",
    approx_bytes: 361_028_672,
};

pub const QWEN3_MMPROJ_SPEC: LlamaAssetSpec = LlamaAssetSpec {
    file_name: "mmproj-Qwen3-TTS-12Hz-0.6B-Base-bf16.gguf",
    official_url: "https://huggingface.co/super-libre/Qwen3-TTS-12Hz-0.6B-Base-GGUF/resolve/efeebc21542e1248b991b9716b91a5be228301df/mmproj-Qwen3-TTS-12Hz-0.6B-Base-bf16.gguf",
    sha256: "c9064f17ad63b06db1ef8b94c4ef67b7985d38cb21a3f3c615b95da13eda73e9",
    approx_bytes: 760_588_192,
};

pub const QWEN3_TOTAL_APPROX_BYTES: u64 =
    QWEN3_TALKER_SPEC.approx_bytes + QWEN3_MMPROJ_SPEC.approx_bytes;

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub const LLAMA_RUNTIME_SPEC: Option<LlamaAssetSpec> = Some(LlamaAssetSpec {
    file_name: "llama-b13710-bin-macos-arm64.tar.gz",
    official_url: "https://github.com/ggml-org/llama.cpp/releases/download/b13710/llama-b13710-bin-macos-arm64.tar.gz",
    sha256: "b7230e12bf630c17c6a152aed77c5c9f9e2e154203013c0e54d5c1be7febb55d",
    approx_bytes: 18_000_000,
});

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
pub const LLAMA_RUNTIME_SPEC: Option<LlamaAssetSpec> = Some(LlamaAssetSpec {
    file_name: "llama-b13710-bin-win-cpu-x64.zip",
    official_url: "https://github.com/ggml-org/llama.cpp/releases/download/b13710/llama-b13710-bin-win-cpu-x64.zip",
    sha256: "bcb60afc6f5d6ef4bb534fc150429d91862a2d1596aa6a7994a03464664593b8",
    approx_bytes: 27_800_000,
});

#[cfg(all(target_os = "windows", target_arch = "aarch64"))]
pub const LLAMA_RUNTIME_SPEC: Option<LlamaAssetSpec> = Some(LlamaAssetSpec {
    file_name: "llama-b13710-bin-win-cpu-arm64.zip",
    official_url: "https://github.com/ggml-org/llama.cpp/releases/download/b13710/llama-b13710-bin-win-cpu-arm64.zip",
    sha256: "0f5475e2d74f1dfc12b3f5814426c0c7ec2c2e696717a6af470192e1300b06e7",
    approx_bytes: 15_700_000,
});

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub const LLAMA_RUNTIME_SPEC: Option<LlamaAssetSpec> = Some(LlamaAssetSpec {
    file_name: "llama-b13710-bin-ubuntu-x64.tar.gz",
    official_url: "https://github.com/ggml-org/llama.cpp/releases/download/b13710/llama-b13710-bin-ubuntu-x64.tar.gz",
    sha256: "6ba5cdcfdaba4168a839c376a87619314eaa0fa2722d8e2653572556d8387c1c",
    approx_bytes: 24_900_000,
});

#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
pub const LLAMA_RUNTIME_SPEC: Option<LlamaAssetSpec> = Some(LlamaAssetSpec {
    file_name: "llama-b13710-bin-ubuntu-arm64.tar.gz",
    official_url: "https://github.com/ggml-org/llama.cpp/releases/download/b13710/llama-b13710-bin-ubuntu-arm64.tar.gz",
    sha256: "e589a316a56925268b60adb13f9516f9f0a1d737b3175d5050fd1c925c70b8d8",
    approx_bytes: 20_300_000,
});

#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "windows", target_arch = "aarch64"),
    all(target_os = "linux", target_arch = "x86_64"),
    all(target_os = "linux", target_arch = "aarch64"),
)))]
pub const LLAMA_RUNTIME_SPEC: Option<LlamaAssetSpec> = None;

pub fn llama_runtime_dir(root: &Path) -> PathBuf {
    root.join(RUNTIME_DIR_NAME).join(LLAMA_RUNTIME_VERSION)
}

pub fn ref_voices_dir(root: &Path) -> PathBuf {
    root.join(REF_VOICES_DIR_NAME)
}

fn find_file_recursive(dir: &Path, matcher: &dyn Fn(&str) -> bool, max_depth: usize) -> Option<PathBuf> {
    if max_depth == 0 || !dir.exists() {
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

pub fn discover_llama_server(dir: &Path) -> Option<PathBuf> {
    if !dir.exists() {
        return None;
    }
    find_file_recursive(
        dir,
        &|name: &str| {
            #[cfg(target_os = "windows")]
            {
                name.eq_ignore_ascii_case("llama-server.exe")
            }
            #[cfg(not(target_os = "windows"))]
            {
                name == "llama-server"
            }
        },
        4,
    )
}

#[derive(Debug, Clone)]
pub struct Qwen3Files {
    pub talker: PathBuf,
    pub mmproj: PathBuf,
}

pub fn discover_qwen3_files(dir: &Path) -> Option<Qwen3Files> {
    if !dir.exists() {
        return None;
    }
    let talker = dir.join(QWEN3_TALKER_SPEC.file_name);
    let mmproj = dir.join(QWEN3_MMPROJ_SPEC.file_name);
    let talker_ok = std::fs::metadata(&talker).is_ok_and(|m| m.is_file() && m.len() > 0);
    let mmproj_ok = std::fs::metadata(&mmproj).is_ok_and(|m| m.is_file() && m.len() > 0);
    if talker_ok && mmproj_ok {
        Some(Qwen3Files { talker, mmproj })
    } else {
        None
    }
}

pub fn has_verified_file(path: &Path, expected_bytes: u64) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() == expected_bytes)
}

pub fn validate_ref_audio_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("参考音频标识无效".into());
    }
    if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') {
        return Err("参考音频标识包含非法路径字符".into());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
    {
        return Err("参考音频标识包含非法字符".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.ends_with(".wav") && !lower.ends_with(".mp3") {
        return Err("参考音频仅支持 WAV 或 MP3 格式".into());
    }
    Ok(trimmed.to_string())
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

pub fn generate_session_token() -> String {
    #[cfg(unix)]
    {
        use std::io::Read;
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            let mut buf = [0u8; 32];
            if f.read_exact(&mut buf).is_ok() {
                return hex_lower(&buf);
            }
        }
    }
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::time::SystemTime;

    let mut hasher = Sha256::new();
    for _ in 0..4 {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(Instant::now().elapsed().as_nanos() as u64);
        hasher.update(h.finish().to_le_bytes());
    }
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    hasher.update(nanos.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    hex_lower(&hasher.finalize())
}

#[derive(Debug, Clone, Serialize)]
pub struct LlamaTtsRequest {
    pub input: String,
    pub lang: String,
    pub repeat_penalty: f32,
    pub n_predict: i32,
    pub response_format: &'static str,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stream: bool,
    pub seed: i64,
    pub temperature: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker_ref_b64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker_ref_text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum LocalTtsStreamEvent {
    Chunk {
        #[serde(rename = "pcm16Base64")]
        pcm16_base64: String,
        #[serde(rename = "sampleRate")]
        sample_rate: i32,
    },
    Done {
        #[serde(rename = "sampleRate")]
        sample_rate: i32,
    },
}

/// 根据文本等效字数动态估算 Qwen3-TTS 最大音频帧数（12Hz 帧率），避免异常句拖满 512 帧。
pub fn estimate_qwen3_max_frames(text: &str) -> i32 {
    let mut effective = 0.0f32;
    for ch in text.chars() {
        if ch.is_whitespace() {
            continue;
        }
        if matches!(
            ch,
            '，' | '。' | '！' | '？' | '；' | '：' | '、' | ',' | '.' | '!' | '?' | ';' | ':' | '—' | '…'
        ) {
            effective += 0.6;
        } else if ('\u{3040}'..='\u{30ff}').contains(&ch)
            || ('\u{4e00}'..='\u{9fff}').contains(&ch)
            || ('\u{ac00}'..='\u{d7af}').contains(&ch)
        {
            effective += 1.0;
        } else {
            effective += 0.35;
        }
    }
    ((effective * 3.5).ceil() as i32 + 80).clamp(144, 420)
}

/// 从 `audio/pcm;rate=24000;...` 响应头提取采样率，异常时回退 24000 Hz。
pub fn parse_pcm_sample_rate(content_type: Option<&str>) -> i32 {
    let Some(header) = content_type else {
        return 24_000;
    };
    for part in header.split(';') {
        let trimmed = part.trim();
        if let Some(rest) = trimmed.strip_prefix("rate=") {
            if let Ok(rate) = rest.trim().parse::<i32>() {
                return rate.clamp(8_000, 96_000);
            }
        }
    }
    24_000
}

#[cfg(desktop)]
pub struct LoadedLlamaServer {
    pub model_id: String,
    pub port: u16,
    pub api_key: String,
    child: std::process::Child,
    stderr_tail: Arc<Mutex<String>>,
    pub last_used: Instant,
}

#[cfg(desktop)]
impl Drop for LoadedLlamaServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(desktop)]
impl LoadedLlamaServer {
    pub fn spawn(server_bin: &Path, model_id: &str, files: &Qwen3Files) -> Result<Self, String> {
        use std::io::Read;
        use std::net::TcpListener;
        use std::process::{Command, Stdio};

        let server_dir = server_bin
            .parent()
            .ok_or_else(|| "llama-server 所在目录无效".to_string())?;

        // Unix 解压后确保具备可执行权限
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(server_bin) {
                let mut perms = meta.permissions();
                if perms.mode() & 0o111 == 0 {
                    perms.set_mode(perms.mode() | 0o755);
                    let _ = std::fs::set_permissions(server_bin, perms);
                }
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|err| format!("分配本地回环端口失败：{err}"))?;
        let port = listener
            .local_addr()
            .map_err(|err| format!("读取本地回环端口失败：{err}"))?
            .port();
        drop(listener);

        let api_key = generate_session_token();
        let mut cmd = Command::new(server_bin);
        cmd.current_dir(server_dir)
            .arg("-m")
            .arg(&files.talker)
            .arg("-mm")
            .arg(&files.mmproj)
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(port.to_string())
            .arg("--no-webui")
            .arg("--sleep-idle-seconds")
            .arg("300")
            .arg("-fa")
            .arg("on")
            .arg("-c")
            .arg("2048")
            .arg("-np")
            .arg("1")
            .env("LLAMA_API_KEY", &api_key)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let dir_str = server_dir.to_string_lossy().to_string();
            let next_ld = match std::env::var("LD_LIBRARY_PATH") {
                Ok(existing) if !existing.is_empty() => format!("{dir_str}:{existing}"),
                _ => dir_str,
            };
            cmd.env("LD_LIBRARY_PATH", next_ld);
        }

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("启动 Qwen3-TTS 本地推理服务失败：{err}"))?;

        let stderr_tail = Arc::new(Mutex::new(String::new()));
        if let Some(mut stderr) = child.stderr.take() {
            let tail_ref = Arc::clone(&stderr_tail);
            std::thread::spawn(move || {
                let mut buf = [0u8; 512];
                while let Ok(n) = stderr.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let chunk = String::from_utf8_lossy(&buf[..n]);
                    if let Ok(mut tail) = tail_ref.lock() {
                        tail.push_str(&chunk);
                        if tail.len() > STDERR_TAIL_MAX_BYTES {
                            let drop_to = tail.len() - STDERR_TAIL_MAX_BYTES;
                            let safe_start = tail
                                .char_indices()
                                .map(|(idx, _)| idx)
                                .find(|idx| *idx >= drop_to)
                                .unwrap_or(tail.len());
                            tail.drain(..safe_start);
                        }
                    }
                }
            });
        }

        Ok(Self {
            model_id: model_id.to_string(),
            port,
            api_key,
            child,
            stderr_tail,
            last_used: Instant::now(),
        })
    }

    pub fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub fn exit_error(&mut self) -> Option<String> {
        match self.child.try_wait() {
            Ok(Some(status)) => {
                let tail = self
                    .stderr_tail
                    .lock()
                    .ok()
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
                if tail.is_empty() {
                    Some(format!("llama-server 意外退出（状态码：{status}）"))
                } else {
                    Some(format!("llama-server 意外退出（{status}）：{tail}"))
                }
            }
            Ok(None) => None,
            Err(err) => Some(format!("检测 llama-server 状态失败：{err}")),
        }
    }

    pub fn stderr_snapshot(&self) -> String {
        self.stderr_tail
            .lock()
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    }
}

#[cfg(desktop)]
pub async fn wait_for_llama_health(port: u16, api_key: &str) -> Result<(), String> {
    let client = Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|_| "初始化本地健康检查客户端失败".to_string())?;
    let url = format!("http://127.0.0.1:{port}/health");
    let res = client
        .get(url)
        .bearer_auth(api_key)
        .send()
        .await
        .map_err(|err| format!("健康检查连接失败：{err}"))?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("HTTP {}", res.status().as_u16()))
    }
}

#[cfg(desktop)]
pub async fn poll_server_ready(
    state_check: impl Fn() -> Result<Option<String>, String>,
    port: u16,
    api_key: &str,
) -> Result<(), String> {
    let started = Instant::now();
    loop {
        if let Some(exit_err) = state_check()? {
            return Err(exit_err);
        }
        if wait_for_llama_health(port, api_key).await.is_ok() {
            return Ok(());
        }
        if started.elapsed() >= SERVER_STARTUP_TIMEOUT {
            return Err("Qwen3-TTS 本地推理服务启动超时（60 秒）".into());
        }
        tokio::time::sleep(SERVER_HEALTH_POLL_INTERVAL).await;
    }
}

#[cfg(desktop)]
pub async fn synthesize_wav(
    port: u16,
    api_key: &str,
    req: &LlamaTtsRequest,
) -> Result<Vec<u8>, String> {
    let client = Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .timeout(SERVER_SYNTH_TIMEOUT)
        .build()
        .map_err(|_| "初始化本地合成客户端失败".to_string())?;

    let body = serde_json::to_vec(req)
        .map_err(|err| format!("序列化 Qwen3-TTS 请求失败：{err}"))?;
    let url = format!("http://127.0.0.1:{port}/tts");
    let res = client
        .post(url)
        .bearer_auth(api_key)
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|err| format!("调用 Qwen3-TTS 本地服务失败：{err}"))?;

    if !res.status().is_success() {
        let code = res.status().as_u16();
        let detail = res.text().await.unwrap_or_default();
        let trimmed = detail.trim();
        let short = if trimmed.chars().count() > 240 {
            trimmed.chars().take(240).collect::<String>()
        } else {
            trimmed.to_string()
        };
        if short.is_empty() {
            return Err(format!("Qwen3-TTS 合成失败（HTTP {code}）"));
        }
        return Err(format!("Qwen3-TTS 合成失败（HTTP {code}）：{short}"));
    }

    if res
        .content_length()
        .is_some_and(|len| len as usize > MAX_LLAMA_RESPONSE_BYTES)
    {
        return Err("Qwen3-TTS 返回音频体积超出 25 MiB 安全上限".into());
    }
    let bytes = res
        .bytes()
        .await
        .map_err(|err| format!("读取 Qwen3-TTS 音频响应失败：{err}"))?;
    if bytes.is_empty() {
        return Err("Qwen3-TTS 返回了空音频".into());
    }
    if bytes.len() > MAX_LLAMA_RESPONSE_BYTES {
        return Err("Qwen3-TTS 返回音频体积超出 25 MiB 安全上限".into());
    }
    Ok(bytes.to_vec())
}

#[cfg(desktop)]
pub async fn synthesize_pcm16_stream(
    port: u16,
    api_key: &str,
    req: &LlamaTtsRequest,
    mut on_chunk: impl FnMut(&[u8], i32) -> Result<(), String>,
) -> Result<i32, String> {
    let client = Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .timeout(SERVER_SYNTH_TIMEOUT)
        .build()
        .map_err(|_| "初始化本地流式合成客户端失败".to_string())?;

    let body = serde_json::to_vec(req)
        .map_err(|err| format!("序列化 Qwen3-TTS 流式请求失败：{err}"))?;
    let url = format!("http://127.0.0.1:{port}/tts");
    let mut res = client
        .post(url)
        .bearer_auth(api_key)
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|err| format!("调用 Qwen3-TTS 流式服务失败：{err}"))?;

    if !res.status().is_success() {
        let code = res.status().as_u16();
        let detail = res.text().await.unwrap_or_default();
        let trimmed = detail.trim();
        let short = if trimmed.chars().count() > 240 {
            trimmed.chars().take(240).collect::<String>()
        } else {
            trimmed.to_string()
        };
        if short.is_empty() {
            return Err(format!("Qwen3-TTS 流式合成失败（HTTP {code}）"));
        }
        return Err(format!("Qwen3-TTS 流式合成失败（HTTP {code}）：{short}"));
    }

    let sample_rate = parse_pcm_sample_rate(
        res.headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
    );
    let mut total_bytes = 0usize;
    let mut residual_byte: Option<u8> = None;

    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|err| format!("读取 Qwen3-TTS 流式音频失败：{err}"))?
    {
        if chunk.is_empty() {
            continue;
        }
        total_bytes = total_bytes.saturating_add(chunk.len());
        if total_bytes > MAX_LLAMA_RESPONSE_BYTES {
            return Err("Qwen3-TTS 流式音频体积超出 25 MiB 安全上限".into());
        }

        // 网络分块可能切在 16-bit 采样点中间，用 1 字节残留缓冲保证每次回调严格 2 字节对齐
        let mut combined = Vec::with_capacity(chunk.len() + usize::from(residual_byte.is_some()));
        if let Some(prev) = residual_byte.take() {
            combined.push(prev);
        }
        combined.extend_from_slice(&chunk);
        if combined.len() % 2 == 1 {
            residual_byte = combined.pop();
        }
        if !combined.is_empty() {
            on_chunk(&combined, sample_rate)?;
        }
    }

    if total_bytes < 2 {
        return Err("Qwen3-TTS 未返回有效流式音频".into());
    }
    Ok(sample_rate)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ref_audio_id_strictly() {
        assert_eq!(
            validate_ref_audio_id("a1b2c3d4e5f60708.wav").unwrap(),
            "a1b2c3d4e5f60708.wav"
        );
        assert_eq!(
            validate_ref_audio_id("sample_01-jp.MP3").unwrap(),
            "sample_01-jp.MP3"
        );
        assert!(validate_ref_audio_id("").is_err());
        assert!(validate_ref_audio_id("../secret.wav").is_err());
        assert!(validate_ref_audio_id("/etc/passwd.wav").is_err());
        assert!(validate_ref_audio_id("sub/voice.wav").is_err());
        assert!(validate_ref_audio_id("bad\\voice.wav").is_err());
        assert!(validate_ref_audio_id("foo.exe").is_err());
    }

    #[test]
    fn generates_distinct_64_char_hex_session_tokens() {
        let a = generate_session_token();
        let b = generate_session_token();
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert!(b.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_ne!(a, b);
    }

    #[test]
    fn discovers_qwen3_files_only_when_both_present() {
        let temp = std::env::temp_dir().join(format!("homura_qwen3_discover_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&temp);
        std::fs::create_dir_all(&temp).unwrap();
        std::fs::write(temp.join(QWEN3_TALKER_SPEC.file_name), b"talker").unwrap();
        assert!(discover_qwen3_files(&temp).is_none());

        std::fs::write(temp.join(QWEN3_MMPROJ_SPEC.file_name), b"mmproj").unwrap();
        let found = discover_qwen3_files(&temp).expect("both gguf files should be discovered");
        assert!(found.talker.ends_with(QWEN3_TALKER_SPEC.file_name));
        assert!(found.mmproj.ends_with(QWEN3_MMPROJ_SPEC.file_name));

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn serializes_llama_tts_request_without_speed_field() {
        let req = LlamaTtsRequest {
            input: "你好世界".to_string(),
            lang: "zh".to_string(),
            repeat_penalty: 1.05,
            n_predict: 144,
            response_format: "wav",
            stream: false,
            seed: 42,
            temperature: 0.62,
            speaker_ref_b64: None,
            speaker_ref_text: None,
        };
        let value = serde_json::to_value(&req).unwrap();
        assert!(value.get("speed").is_none());
        assert!(value.get("stream").is_none());
        assert!(value.get("speaker_ref_b64").is_none());
        assert_eq!(value["lang"], "zh");
        assert_eq!(value["seed"], 42);

        let stream_req = LlamaTtsRequest { stream: true, response_format: "pcm16", ..req };
        let stream_val = serde_json::to_value(&stream_req).unwrap();
        assert_eq!(stream_val["stream"], true);
        assert_eq!(stream_val["response_format"], "pcm16");
    }

    #[test]
    fn estimates_qwen3_max_frames_with_safe_bounds() {
        assert_eq!(estimate_qwen3_max_frames("你好"), 144);
        let mid = estimate_qwen3_max_frames("黑暗中，手机屏幕发着白光。斗真毫不犹豫地把话讲完。");
        assert!((144..=240).contains(&mid));
        let long = estimate_qwen3_max_frames(&"这是一段很长的轻小说正文内容。".repeat(20));
        assert_eq!(long, 420);
    }

    #[test]
    fn parses_pcm_sample_rate_header() {
        assert_eq!(
            parse_pcm_sample_rate(Some("audio/pcm;rate=24000;encoding=signed-int;bits=16")),
            24_000
        );
        assert_eq!(parse_pcm_sample_rate(Some("audio/pcm; rate=16000")), 16_000);
        assert_eq!(parse_pcm_sample_rate(Some("audio/wav")), 24_000);
        assert_eq!(parse_pcm_sample_rate(None), 24_000);
    }

    #[test]
    fn qwen3_weight_urls_are_pinned_to_immutable_hf_commit() {
        assert!(!QWEN3_TALKER_SPEC.official_url.contains("/resolve/main/"));
        assert!(!QWEN3_MMPROJ_SPEC.official_url.contains("/resolve/main/"));
        assert_eq!(
            QWEN3_TALKER_SPEC.official_url,
            "https://huggingface.co/super-libre/Qwen3-TTS-12Hz-0.6B-Base-GGUF/resolve/efeebc21542e1248b991b9716b91a5be228301df/Qwen3-TTS-12Hz-0.6B-Base-Q4_K_M.gguf"
        );
        assert_eq!(
            QWEN3_MMPROJ_SPEC.official_url,
            "https://huggingface.co/super-libre/Qwen3-TTS-12Hz-0.6B-Base-GGUF/resolve/efeebc21542e1248b991b9716b91a5be228301df/mmproj-Qwen3-TTS-12Hz-0.6B-Base-bf16.gguf"
        );
        assert_eq!(QWEN3_TOTAL_APPROX_BYTES, 1_121_616_864);
    }
}
