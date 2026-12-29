/* ============================================================================
HOMURA · 跨端 HTTP TTS 合成代理
----------------------------------------------------------------------------
在原生侧代发用户配置的 HTTP/HTTPS TTS 请求，规避 WebView CORS 限制并统一
处理 Android 随包根证书、系统代理、局域网直连与响应大小/超时限额。
========================================================================== */

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{
    header::{self, HeaderMap, HeaderName, HeaderValue},
    Client, Method, Url,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::IpAddr;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
#[cfg(target_os = "android")]
use webpki_root_certs::TLS_SERVER_ROOT_CERTS;

const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MIN_TIMEOUT_MS: u64 = 1_000;
const MAX_TIMEOUT_MS: u64 = 120_000;
const MAX_CONNECT_TIMEOUT_MS: u64 = 15_000;
const MAX_URL_LEN: usize = 8192;
const MAX_HEADER_COUNT: usize = 64;
const MAX_HEADER_VALUE_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_AUDIO_BYTES: usize = 20 * 1024 * 1024;
const MAX_ERROR_BYTES: usize = 1024;
const MAX_REDIRECTS: usize = 5;
const CREDENTIALS_FILE: &str = "homura-tts-credentials.json";
const CREDENTIALS_TEMP_FILE: &str = ".homura-tts-credentials.json.tmp";
const MAX_CREDENTIAL_BYTES: usize = 64 * 1024;
const MAX_CREDENTIAL_ENTRIES: usize = 128;
const MAX_PRESET_ID_BYTES: usize = 128;
const MAX_API_KEY_BYTES: usize = 4096;
static CREDENTIALS_WRITE: Mutex<()> = Mutex::new(());

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsHttpRequestArgs {
    pub url: String,
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsHttpResponse {
    pub audio_base64: String,
    pub content_type: String,
    pub status: u16,
}

fn validate_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_URL_LEN {
        return Err("TTS 请求地址无效或超过长度限制".into());
    }
    let url = Url::parse(trimmed).map_err(|_| "TTS 请求地址无效".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("TTS 请求地址仅支持有效的 http:// 或 https:// 协议".into());
    }
    Ok(url)
}

fn validate_method(raw: &str) -> Result<Method, String> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "GET" => Ok(Method::GET),
        "POST" => Ok(Method::POST),
        "PUT" => Ok(Method::PUT),
        _ => Err("TTS 请求方法仅支持 GET / POST / PUT".into()),
    }
}

fn clamp_timeout(timeout_ms: Option<u64>) -> Duration {
    Duration::from_millis(
        timeout_ms
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
    )
}

fn build_headers(raw_headers: &HashMap<String, String>) -> Result<HeaderMap, String> {
    if raw_headers.len() > MAX_HEADER_COUNT {
        return Err("TTS 请求头数量超过限制".into());
    }
    let mut headers = HeaderMap::new();
    for (name, value) in raw_headers {
        let name = name.trim();
        if name.is_empty() {
            continue;
        }
        if value.len() > MAX_HEADER_VALUE_BYTES {
            return Err(format!("TTS 请求头 {name} 超过长度限制"));
        }
        let header_name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| format!("TTS 请求头名称无效: {name}"))?;
        let header_value =
            HeaderValue::from_str(value).map_err(|_| format!("TTS 请求头值无效: {name}"))?;
        headers.insert(header_name, header_value);
    }
    Ok(headers)
}

fn host_ip(host: &str) -> Option<IpAddr> {
    host.trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
        .ok()
        .map(|ip| ip.to_canonical())
}

fn is_loopback(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.');
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host_ip(host).is_some_and(|ip| ip.is_loopback())
}

fn is_private_or_link_local_ip(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(ip) => ip.is_private() || ip.is_link_local(),
        IpAddr::V6(ip) => {
            let first = ip.segments()[0];
            (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    }
}

fn is_private_lan_host(url: &Url) -> bool {
    if is_loopback(url) {
        return false;
    }
    let host = url.host_str().unwrap_or_default().trim_end_matches('.');
    host_ip(host).map_or_else(
        || host.ends_with(".local") || !host.contains('.'),
        is_private_or_link_local_ip,
    )
}

async fn local_permission(app: Option<&AppHandle>, request: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    if let Some(app) = app {
        let plugin =
            app.try_state::<tauri_plugin_android_installer::AndroidInstaller<tauri::Wry>>();
        if let Some(plugin) = plugin {
            if plugin.local_network_permission(request).await {
                return Ok(());
            }
        }
        return Err("TTS_LOCAL_NETWORK_PERMISSION: 缺少局域网访问权限".into());
    }
    let _ = (app, request);
    Ok(())
}

fn is_allowed_redirect(prev: &Url, next: &Url) -> bool {
    if !matches!(next.scheme(), "http" | "https") {
        return false;
    }
    if !next.username().is_empty() || next.password().is_some() {
        return false;
    }
    if prev.host_str() != next.host_str() {
        return false;
    }
    if prev.scheme() == next.scheme() {
        return prev.port_or_known_default() == next.port_or_known_default();
    }
    prev.scheme() == "http" && next.scheme() == "https"
}

fn build_client(
    timeout: Duration,
    direct: bool,
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
) -> Result<Client, String> {
    let connect_timeout = timeout.min(Duration::from_millis(MAX_CONNECT_TIMEOUT_MS));
    let mut builder = Client::builder()
        .connect_timeout(connect_timeout)
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= MAX_REDIRECTS {
                return attempt.error("TTS 重定向次数超过上限");
            }
            if let Some(prev) = attempt.previous().last() {
                if !is_allowed_redirect(prev, attempt.url()) {
                    return attempt.error("TTS 拒绝跨源或降级重定向以保护接口凭据");
                }
            }
            attempt.follow()
        }))
        .user_agent(concat!("HOMURA/", env!("CARGO_PKG_VERSION")));

    if direct {
        builder = builder.no_proxy();
    } else if let Some(proxy) = proxy {
        builder = builder.proxy(
            proxy
                .to_reqwest_proxy()
                .map_err(|_| "TTS 代理配置无效".to_string())?,
        );
    } else {
        #[cfg(test)]
        {
            builder = builder.no_proxy();
        }
    }

    // Android 上 reqwest 0.13 需要显式注入随包根证书，否则构建 TLS 客户端会 panic。
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(
        TLS_SERVER_ROOT_CERTS
            .iter()
            .map(|certificate| reqwest::Certificate::from_der(certificate.as_ref()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "TTS TLS 初始化失败".to_string())?,
    );

    builder
        .build()
        .map_err(|_| "TTS 网络初始化失败".to_string())
}

async fn read_error_snippet(response: &mut reqwest::Response) -> String {
    let mut buf = Vec::new();
    while buf.len() < MAX_ERROR_BYTES {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let remaining = MAX_ERROR_BYTES - buf.len();
                let take = chunk.len().min(remaining);
                buf.extend_from_slice(&chunk[..take]);
                if chunk.len() >= remaining {
                    break;
                }
            }
            Ok(None) | Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buf).trim().to_string()
}

async fn synthesize(
    app: Option<&AppHandle>,
    args: TtsHttpRequestArgs,
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
) -> Result<TtsHttpResponse, String> {
    let url = validate_url(&args.url)?;
    let method = validate_method(&args.method)?;
    let headers = build_headers(&args.headers)?;
    let timeout = clamp_timeout(args.timeout_ms);

    if let Some(body) = args.body.as_ref() {
        if body.len() > MAX_BODY_BYTES {
            return Err("TTS 请求体超过 2 MiB 限制".into());
        }
    }

    let loopback = is_loopback(&url);
    let private_lan = is_private_lan_host(&url);
    if private_lan {
        local_permission(app, false).await?;
    }

    let client = build_client(timeout, loopback || private_lan, proxy)?;
    let mut request = client.request(method.clone(), url).headers(headers);
    if method != Method::GET {
        if let Some(body) = args.body {
            request = request.body(body);
        }
    }

    let mut response = request.send().await.map_err(|err| {
        if err.is_timeout() {
            "TTS 网络请求超时".to_string()
        } else if err.is_connect() {
            "TTS 无法连接到服务地址".to_string()
        } else {
            format!("TTS 网络请求失败: {}", err.without_url())
        }
    })?;

    let status = response.status().as_u16();
    if !response.status().is_success() {
        let snippet = read_error_snippet(&mut response).await;
        return if snippet.is_empty() {
            Err(format!("TTS HTTP 请求失败（HTTP {status}）"))
        } else {
            Err(format!("TTS HTTP 请求失败（HTTP {status}）: {snippet}"))
        };
    }

    if response
        .content_length()
        .is_some_and(|size| size > MAX_AUDIO_BYTES as u64)
    {
        return Err("TTS 响应音频超过 20 MiB 上限".into());
    }

    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| format!("TTS 响应读取失败: {}", err.without_url()))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_AUDIO_BYTES {
            return Err("TTS 响应音频超过 20 MiB 上限".into());
        }
        bytes.extend_from_slice(&chunk);
    }

    Ok(TtsHttpResponse {
        audio_base64: STANDARD.encode(&bytes),
        content_type,
        status,
    })
}

fn validate_credentials_map(
    raw: &HashMap<String, String>,
) -> Result<HashMap<String, String>, String> {
    if raw.len() > MAX_CREDENTIAL_ENTRIES {
        return Err("TTS 凭据数量超过上限".into());
    }
    let mut clean = HashMap::new();
    for (raw_id, raw_key) in raw {
        let id = raw_id.trim();
        let key = raw_key.trim();
        if key.is_empty() {
            continue;
        }
        if id.is_empty()
            || id.len() > MAX_PRESET_ID_BYTES
            || id.chars().any(|ch| ch.is_control())
        {
            return Err("TTS 预设标识无效".into());
        }
        if key.len() > MAX_API_KEY_BYTES
            || key.contains('\r')
            || key.contains('\n')
            || key.contains('\0')
        {
            return Err("TTS API Key 参数无效或超限".into());
        }
        clean.insert(id.to_string(), key.to_string());
    }
    Ok(clean)
}

fn clear_credentials(root: &Path) -> Result<(), String> {
    for name in [CREDENTIALS_FILE, CREDENTIALS_TEMP_FILE] {
        let path = root.join(name);
        if path.exists() {
            std::fs::remove_file(path).map_err(|_| "清理原生 TTS 凭据失败".to_string())?;
        }
    }
    Ok(())
}

fn write_credentials_atomic(root: &Path, raw: &HashMap<String, String>) -> Result<(), String> {
    let clean = validate_credentials_map(raw)?;
    if clean.is_empty() {
        return clear_credentials(root);
    }
    std::fs::create_dir_all(root).map_err(|_| "无法创建应用数据目录".to_string())?;
    let target = root.join(CREDENTIALS_FILE);
    let temp = root.join(CREDENTIALS_TEMP_FILE);
    let payload = serde_json::to_vec(&clean).map_err(|_| "TTS 凭据序列化失败".to_string())?;
    if payload.len() > MAX_CREDENTIAL_BYTES {
        return Err("TTS 凭据参数超限".into());
    }
    {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts
            .open(&temp)
            .map_err(|_| "无法写入原生 TTS 凭据临时文件".to_string())?;
        std::io::Write::write_all(&mut file, &payload)
            .map_err(|_| "写入原生 TTS 凭据失败".to_string())?;
        let _ = file.sync_all();
    }
    std::fs::rename(&temp, &target).map_err(|_| {
        let _ = std::fs::remove_file(&temp);
        "保存原生 TTS 凭据失败".to_string()
    })
}

fn read_credentials(root: &Path) -> Result<HashMap<String, String>, String> {
    let target = root.join(CREDENTIALS_FILE);
    if !target.exists() {
        return Ok(HashMap::new());
    }
    let bytes = std::fs::read(&target).map_err(|_| "读取原生 TTS 凭据失败".to_string())?;
    if bytes.len() > MAX_CREDENTIAL_BYTES {
        return Err("原生 TTS 凭据文件超出上限".into());
    }
    let raw: HashMap<String, String> =
        serde_json::from_slice(&bytes).map_err(|_| "原生 TTS 凭据格式损坏".to_string())?;
    validate_credentials_map(&raw)
}

#[tauri::command]
pub async fn tts_http_save_credentials(
    app: AppHandle,
    api_keys: HashMap<String, String>,
) -> Result<(), String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let clean = validate_credentials_map(&api_keys)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = CREDENTIALS_WRITE
            .lock()
            .map_err(|_| "TTS 凭据写入锁异常".to_string())?;
        write_credentials_atomic(&root, &clean)
    })
    .await
    .map_err(|_| "NATIVE_COMMAND_FAILED: TTS 凭据保存任务未完成".to_string())?
}

#[tauri::command]
pub async fn tts_http_load_credentials(app: AppHandle) -> Result<HashMap<String, String>, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    tauri::async_runtime::spawn_blocking(move || read_credentials(&root))
        .await
        .map_err(|_| "NATIVE_COMMAND_FAILED: TTS 凭据读取任务未完成".to_string())?
}

#[tauri::command]
pub async fn tts_http_clear_credentials(app: AppHandle) -> Result<(), String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = CREDENTIALS_WRITE
            .lock()
            .map_err(|_| "TTS 凭据写入锁异常".to_string())?;
        clear_credentials(&root)
    })
    .await
    .map_err(|_| "NATIVE_COMMAND_FAILED: TTS 凭据清理任务未完成".to_string())?
}

#[tauri::command]
pub async fn tts_http_synthesize(
    app: AppHandle,
    args: TtsHttpRequestArgs,
) -> Result<TtsHttpResponse, String> {
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    synthesize(Some(&app), args, proxy.as_ref()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    fn accept_with_timeout(
        listener: &TcpListener,
        stop: &std::sync::atomic::AtomicBool,
        timeout: Duration,
    ) -> Option<std::net::TcpStream> {
        listener.set_nonblocking(true).ok()?;
        let deadline = std::time::Instant::now() + timeout;
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    return Some(stream);
                }
                Err(err)
                    if err.kind() == std::io::ErrorKind::WouldBlock
                        && !stop.load(std::sync::atomic::Ordering::Relaxed)
                        && std::time::Instant::now() < deadline =>
                {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => return None,
            }
        }
    }

    fn read_http_request(stream: &mut std::net::TcpStream) -> (String, Vec<String>, Vec<u8>) {
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut request_line = String::new();
        reader.read_line(&mut request_line).unwrap();
        let mut headers = Vec::new();
        let mut content_length = 0usize;
        loop {
            let mut line = String::new();
            let n = reader.read_line(&mut line).unwrap();
            if n == 0 || line == "\r\n" {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                if k.eq_ignore_ascii_case("content-length") {
                    content_length = v.trim().parse().unwrap_or(0);
                }
            }
            headers.push(line.trim_end().to_string());
        }
        let mut body = vec![0u8; content_length];
        if content_length > 0 {
            reader.read_exact(&mut body).unwrap();
        }
        (request_line.trim_end().to_string(), headers, body)
    }

    #[test]
    fn validates_urls_methods_and_timeouts() {
        assert!(validate_url("https://example.com/tts").is_ok());
        assert!(validate_url("http://127.0.0.1:8080/api/tts").is_ok());
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("ftp://example.com/a").is_err());
        assert!(validate_url("javascript:alert(1)").is_err());
        assert!(validate_url("").is_err());

        assert_eq!(validate_method("get").unwrap(), Method::GET);
        assert_eq!(validate_method("POST").unwrap(), Method::POST);
        assert_eq!(validate_method("Put").unwrap(), Method::PUT);
        assert!(validate_method("DELETE").is_err());

        assert_eq!(clamp_timeout(None), Duration::from_millis(30_000));
        assert_eq!(clamp_timeout(Some(100)), Duration::from_millis(1_000));
        assert_eq!(clamp_timeout(Some(999_999)), Duration::from_millis(120_000));

        assert!(is_loopback(&Url::parse("http://localhost:8080/").unwrap()));
        assert!(is_loopback(&Url::parse("http://127.0.0.1:8080/").unwrap()));
        assert!(is_loopback(&Url::parse("http://[::1]:8080/").unwrap()));
        assert!(is_private_lan_host(
            &Url::parse("http://192.168.1.10:8080/").unwrap()
        ));
        assert!(is_private_lan_host(
            &Url::parse("http://169.254.1.2:8080/").unwrap()
        ));

        // 重定向策略应拒绝降级与带内嵌凭据目标
        let http_url = Url::parse("http://tts.example.com/v1").unwrap();
        let https_url = Url::parse("https://tts.example.com/v1").unwrap();
        let creds_url = Url::parse("https://user:pass@tts.example.com/v1").unwrap();
        assert!(is_allowed_redirect(&http_url, &https_url));
        assert!(!is_allowed_redirect(&https_url, &http_url));
        assert!(!is_allowed_redirect(&https_url, &creds_url));
        assert!(!is_private_lan_host(
            &Url::parse("http://127.0.0.1:8080/").unwrap()
        ));
        assert!(!is_private_lan_host(
            &Url::parse("https://api.example.com/tts").unwrap()
        ));
    }

    #[test]
    fn forwards_post_json_and_returns_audio_base64() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let audio = b"ID3-fake-mp3-payload".to_vec();
        let audio_for_server = audio.clone();

        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_server = stop.clone();
        let worker = std::thread::spawn(move || {
            let mut stream = accept_with_timeout(&listener, &stop_server, Duration::from_secs(5))
                .expect("loopback server did not receive connection");
            let (req_line, headers, body) = read_http_request(&mut stream);
            let resp_head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                audio_for_server.len()
            );
            stream.write_all(resp_head.as_bytes()).unwrap();
            stream.write_all(&audio_for_server).unwrap();
            (req_line, headers, body)
        });

        let dead_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = dead_listener.local_addr().unwrap().port();
        drop(dead_listener);
        let dead_proxy = crate::android_proxy::format_proxy("127.0.0.1", dead_port, &[]).unwrap();

        let mut req_headers = HashMap::new();
        req_headers.insert("Content-Type".into(), "application/json".into());
        req_headers.insert("X-Custom-Key".into(), "secret-token".into());

        let resp = tauri::async_runtime::block_on(synthesize(
            None,
            TtsHttpRequestArgs {
                url: format!("http://{addr}/v1/audio/speech"),
                method: "POST".into(),
                headers: req_headers,
                body: Some(r#"{"input":"你好"}"#.into()),
                timeout_ms: Some(5_000),
            },
            Some(&dead_proxy),
        ));
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        let resp = resp.unwrap();

        let (req_line, headers, body) = worker.join().unwrap();
        assert_eq!(req_line, "POST /v1/audio/speech HTTP/1.1");
        assert!(headers
            .iter()
            .any(|h| h.eq_ignore_ascii_case("x-custom-key: secret-token")));
        assert_eq!(std::str::from_utf8(&body).unwrap(), r#"{"input":"你好"}"#);
        assert_eq!(resp.status, 200);
        assert_eq!(resp.content_type, "audio/mpeg");
        assert_eq!(STANDARD.decode(resp.audio_base64).unwrap(), audio);
    }

    #[test]
    fn returns_readable_error_on_non_2xx_and_truncates_to_1kib() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let long_err = "E".repeat(2048);
        let body_for_server = long_err.clone();

        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_server = stop.clone();
        let worker = std::thread::spawn(move || {
            let Some(mut stream) =
                accept_with_timeout(&listener, &stop_server, Duration::from_secs(5))
            else {
                return;
            };
            let _ = read_http_request(&mut stream);
            let resp_head = format!(
                "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body_for_server.len()
            );
            stream.write_all(resp_head.as_bytes()).unwrap();
            stream.write_all(body_for_server.as_bytes()).unwrap();
        });

        let err = tauri::async_runtime::block_on(synthesize(
            None,
            TtsHttpRequestArgs {
                url: format!("http://{addr}/tts"),
                method: "GET".into(),
                headers: HashMap::new(),
                body: None,
                timeout_ms: Some(5_000),
            },
            None,
        ));
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        let err = err.unwrap_err();

        worker.join().unwrap();
        assert!(err.contains("502"));
        assert!(err.len() <= 1024 + 64);
    }

    #[test]
    fn rejects_invalid_scheme_and_oversized_response() {
        let scheme_err = tauri::async_runtime::block_on(synthesize(
            None,
            TtsHttpRequestArgs {
                url: "file:///etc/hosts".into(),
                method: "GET".into(),
                headers: HashMap::new(),
                body: None,
                timeout_ms: None,
            },
            None,
        ))
        .unwrap_err();
        assert!(scheme_err.contains("http://"));

        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }

        // Content-Length 超过 20 MiB 直接拒绝
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_server = stop.clone();
        let worker = std::thread::spawn(move || {
            let Some(mut stream) =
                accept_with_timeout(&listener, &stop_server, Duration::from_secs(5))
            else {
                return;
            };
            let _ = read_http_request(&mut stream);
            let resp_head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                MAX_AUDIO_BYTES + 1
            );
            let _ = stream.write_all(resp_head.as_bytes());
        });

        let size_err = tauri::async_runtime::block_on(synthesize(
            None,
            TtsHttpRequestArgs {
                url: format!("http://{addr}/big"),
                method: "GET".into(),
                headers: HashMap::new(),
                body: None,
                timeout_ms: Some(5_000),
            },
            None,
        ));
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        let size_err = size_err.unwrap_err();
        worker.join().unwrap();
        assert!(size_err.contains("20 MiB"), "unexpected error: {size_err}");

        // 无 Content-Length 的流式响应超过 20 MiB 也拒绝
        let listener2 = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr2 = listener2.local_addr().unwrap();
        let stop2 = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_server2 = stop2.clone();
        let worker2 = std::thread::spawn(move || {
            let Some(mut stream) =
                accept_with_timeout(&listener2, &stop_server2, Duration::from_secs(5))
            else {
                return;
            };
            let _ = read_http_request(&mut stream);
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nConnection: close\r\n\r\n",
            );
            let block = vec![0u8; 256 * 1024];
            let mut sent = 0usize;
            while sent <= MAX_AUDIO_BYTES + block.len() {
                if stream.write_all(&block).is_err() {
                    break;
                }
                sent += block.len();
            }
        });

        let stream_err = tauri::async_runtime::block_on(synthesize(
            None,
            TtsHttpRequestArgs {
                url: format!("http://{addr2}/stream-big"),
                method: "GET".into(),
                headers: HashMap::new(),
                body: None,
                timeout_ms: Some(10_000),
            },
            None,
        ));
        stop2.store(true, std::sync::atomic::Ordering::Relaxed);
        let stream_err = stream_err.unwrap_err();
        let _ = worker2.join();
        assert!(stream_err.contains("20 MiB"), "unexpected error: {stream_err}");
    }

    #[test]
    fn redirects_and_credentials_enforce_security_boundaries() {
        assert!(is_allowed_redirect(
            &Url::parse("https://api.example.com/v1/tts").unwrap(),
            &Url::parse("https://api.example.com/v2/tts").unwrap()
        ));
        assert!(is_allowed_redirect(
            &Url::parse("http://tts.example.com/v1/tts").unwrap(),
            &Url::parse("https://tts.example.com/v1/tts").unwrap()
        ));
        assert!(!is_allowed_redirect(
            &Url::parse("https://api.example.com/v1/tts").unwrap(),
            &Url::parse("http://api.example.com/v1/tts").unwrap()
        ));
        assert!(!is_allowed_redirect(
            &Url::parse("https://api.example.com/v1/tts").unwrap(),
            &Url::parse("https://evil.example.net/steal").unwrap()
        ));
        assert!(!is_allowed_redirect(
            &Url::parse("https://api.example.com/v1/tts").unwrap(),
            &Url::parse("http://127.0.0.1:8080/internal").unwrap()
        ));

        let temp_dir = std::env::temp_dir().join(format!(
            "homura_tts_creds_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&temp_dir);

        let mut keys = HashMap::new();
        keys.insert("p1".into(), "sk-secret-1".into());
        keys.insert("empty".into(), "   ".into());
        write_credentials_atomic(&temp_dir, &keys).unwrap();
        let loaded = read_credentials(&temp_dir).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded.get("p1").map(String::as_str), Some("sk-secret-1"));

        let mut bad = HashMap::new();
        bad.insert("p1".into(), "bad\r\nheader".into());
        assert!(write_credentials_atomic(&temp_dir, &bad).is_err());

        clear_credentials(&temp_dir).unwrap();
        assert!(read_credentials(&temp_dir).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
