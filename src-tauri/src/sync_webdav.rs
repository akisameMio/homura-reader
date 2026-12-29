/* ============================================================================
HOMURA · WebDAV 元数据同步与原文件指纹
----------------------------------------------------------------------------
原生网络只访问已配置目录中的固定文档，保留 TLS 校验与条件写入；文件指纹
只允许读取应用私有原文件目录，按块处理，不把整本书搬进 WebView。
========================================================================== */

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{header, Certificate, Client, Method, Url};
use rustls::pki_types::{pem::PemObject, CertificateDer};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::net::{IpAddr, SocketAddr};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
#[cfg(target_os = "android")]
use webpki_root_certs::TLS_SERVER_ROOT_CERTS;

const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_CERTIFICATE_BYTES: usize = 16 * 1024;
const MAX_CREDENTIAL_BYTES: usize = 64 * 1024;
const MAX_SOURCE_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const CREDENTIALS_FILE: &str = "homura-webdav-credentials.json";
const CREDENTIALS_TEMP_FILE: &str = ".homura-webdav-credentials.json.tmp";
static CREDENTIALS_WRITE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredWebDavCredentials {
    pub url: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    allow_http: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    certificate: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavTrust {
    allow_http: bool,
    has_certificate: bool,
}

impl From<&StoredWebDavCredentials> for WebDavTrust {
    fn from(creds: &StoredWebDavCredentials) -> Self {
        Self {
            allow_http: creds.allow_http,
            has_certificate: creds.certificate.is_some(),
        }
    }
}

#[derive(Serialize)]
pub struct DavResponse {
    status: u16,
    etag: Option<String>,
    body: String,
}

pub(crate) fn parse_webdav_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "WebDAV 地址无效".to_string())?;
    if raw.len() > 4096
        || !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("WebDAV 地址无效".into());
    }
    Ok(url)
}

fn endpoint(raw: &str) -> Result<Url, String> {
    let url = parse_webdav_url(raw)?;
    if !url.path().ends_with("/homura-sync-v1.json") {
        return Err("WebDAV 地址须指向固定同步文档".into());
    }
    Ok(url)
}

fn is_loopback(url: &Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

fn host_ip(host: &str) -> Option<IpAddr> {
    host.trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
        .ok()
        .map(|ip| ip.to_canonical())
}

fn is_private(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(ip) => ip.is_private(),
        IpAddr::V6(ip) => ip.segments()[0] & 0xfe00 == 0xfc00,
    }
}

fn is_lan_host(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default().trim_end_matches('.');
    host_ip(host).map_or_else(
        || host.ends_with(".local") || !host.contains('.'),
        is_private,
    )
}

fn scoped_trust<'a>(
    creds: Option<&'a StoredWebDavCredentials>,
    root: &Url,
    username: &str,
) -> Result<Option<&'a StoredWebDavCredentials>, String> {
    let trust = creds.filter(|saved| saved.url == root.as_str() && saved.username == username);
    if root.scheme() == "http" && !is_loopback(root) && !trust.is_some_and(|saved| saved.allow_http)
    {
        return Err("WEBDAV_HTTP_NOT_ALLOWED".into());
    }
    Ok(trust)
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
        return Err("WEBDAV_LOCAL_NETWORK_PERMISSION".into());
    }
    let _ = (app, request);
    Ok(())
}

async fn resolve_private(url: &Url) -> Result<Option<Vec<SocketAddr>>, String> {
    let host = url.host_str().ok_or("WebDAV 地址无效")?;
    if let Some(ip) = host_ip(host) {
        return if is_private(ip) {
            Ok(None)
        } else {
            Err("WEBDAV_HTTP_PRIVATE_ONLY".into())
        };
    }
    let port = url.port_or_known_default().ok_or("WebDAV 地址无效")?;
    let addrs: Vec<_> = tokio::time::timeout(
        Duration::from_secs(15),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| "WEBDAV_TIMEOUT")?
    .map_err(|_| "WEBDAV_DNS")?
    .collect();
    if addrs.is_empty() || !addrs.iter().all(|addr| is_private(addr.ip())) {
        return Err("WEBDAV_HTTP_PRIVATE_ONLY".into());
    }
    Ok(Some(addrs))
}

fn quoted_strong_etag(value: &str) -> bool {
    value.len() <= 1024
        && value.starts_with('"')
        && value.ends_with('"')
        && value.len() >= 2
        && value.as_bytes()[1..value.len() - 1]
            .iter()
            .all(|byte| *byte == 0x21 || (0x23..=0x7e).contains(byte) || *byte >= 0x80)
}

// 兼容坚果云等返回未加引号 ETag 的 WebDAV 服务：仅接受安全可见 ASCII 令牌，排除弱 ETag 前缀与通配符。
fn unquoted_etag(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 1024
        && value != "*"
        && !value.starts_with("W/")
        && !value.starts_with("w/")
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'.' | b'_' | b':' | b'=' | b'+' | b'/' | b'-')
        })
}

fn strong_etag(value: &str) -> bool {
    quoted_strong_etag(value) || unquoted_etag(value)
}

fn http_builder(
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
    direct: bool,
) -> Result<reqwest::ClientBuilder, String> {
    let builder = Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("HOMURA/", env!("CARGO_PKG_VERSION")));
    if direct {
        return Ok(builder.no_proxy());
    }
    Ok(match proxy {
        Some(proxy) => builder.proxy(
            proxy
                .to_reqwest_proxy()
                .map_err(|_| "WebDAV 代理配置无效".to_string())?,
        ),
        None => {
            #[cfg(test)]
            let builder = builder.no_proxy();
            builder
        }
    })
}

fn build_http_client(
    builder: reqwest::ClientBuilder,
    certificate: Option<&str>,
) -> Result<Client, String> {
    if let Some(certificate) = certificate {
        let der = STANDARD
            .decode(certificate)
            .map_err(|_| "WEBDAV_INVALID_CERTIFICATE")?;
        let certificate = Certificate::from_der(&der).map_err(|_| "WEBDAV_INVALID_CERTIFICATE")?;
        return builder
            .tls_certs_only([certificate])
            .build()
            .map_err(|_| "WEBDAV_INVALID_CERTIFICATE".into());
    }
    // 与更新下载器一样，Android 使用随包根证书，避免未初始化 JNI 校验器。
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(
        TLS_SERVER_ROOT_CERTS
            .iter()
            .map(|certificate| reqwest::Certificate::from_der(certificate.as_ref()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "WebDAV TLS 初始化失败".to_string())?,
    );
    builder
        .build()
        .map_err(|_| "WebDAV 网络初始化失败".to_string())
}

pub(crate) async fn connection_client(
    app: Option<&AppHandle>,
    root: &Url,
    username: &str,
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
) -> Result<Client, String> {
    let creds = if let Some(app) = app {
        let data = app
            .path()
            .app_data_dir()
            .map_err(|_| "WEBDAV_REQUEST_FAILED")?;
        tauri::async_runtime::spawn_blocking(move || read_credentials(&data))
            .await
            .map_err(|_| "WEBDAV_REQUEST_FAILED")??
    } else {
        None
    };
    let trust = scoped_trust(creds.as_ref(), root, username)?;
    let private_http = root.scheme() == "http" && !is_loopback(root);
    let certificate = trust.and_then(|saved| saved.certificate.as_deref());
    let local = !is_loopback(root) && (private_http || is_lan_host(root));
    if !is_loopback(root) && (local || certificate.is_some()) {
        local_permission(app, false).await?;
    }
    let mut builder = http_builder(proxy, local || is_loopback(root))?;
    if private_http {
        if let Some(addrs) = resolve_private(root).await? {
            // 使用已验证的地址连接，避免在发出明文请求时重新解析域名。
            builder = builder.resolve_to_addrs(root.host_str().unwrap_or_default(), &addrs);
        }
    }
    build_http_client(builder, certificate)
}

async fn request(
    raw_url: String,
    username: String,
    password: String,
    method: String,
    body: Option<String>,
    etag: Option<String>,
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
    app: Option<&AppHandle>,
) -> Result<DavResponse, String> {
    let url = endpoint(&raw_url)?;
    if username.len() > 2048
        || password.len() > 32768
        || username.contains([':', '\r', '\n', '\0'])
        || password.contains(['\r', '\n', '\0'])
        || body.as_ref().is_some_and(|body| body.len() > MAX_BYTES)
        || etag.as_ref().is_some_and(|tag| !strong_etag(tag))
    {
        return Err("WebDAV 请求参数无效或超过限制".into());
    }
    let method = match method.as_str() {
        "GET" if body.is_none() => Method::GET,
        "PUT" if body.is_some() => Method::PUT,
        "OPTIONS" if body.is_none() => Method::OPTIONS,
        _ => return Err("WebDAV 请求方法无效".into()),
    };
    let root = url.join("./").map_err(|_| "WebDAV 地址无效")?;
    let client = connection_client(app, &root, &username, proxy).await?;
    let mut request = client
        .request(method.clone(), url)
        .header(header::ACCEPT, "application/json")
        .header(header::ACCEPT_ENCODING, "identity");
    if method == Method::GET {
        request = request.header(header::CACHE_CONTROL, "no-cache");
    }
    if !username.is_empty() || !password.is_empty() {
        request = request.basic_auth(username, Some(password));
    }
    if method == Method::PUT {
        request = request.header(header::CONTENT_TYPE, "application/json; charset=utf-8");
        request = match etag {
            Some(etag) => request.header(header::IF_MATCH, etag),
            None => request.header(header::IF_NONE_MATCH, "*"),
        };
        request = request.body(body.unwrap_or_default());
    }
    let mut response = request
        .send()
        .await
        .map_err(|_| "WebDAV 网络请求失败".to_string())?;
    let status = response.status().as_u16();
    let etag = response
        .headers()
        .get(header::ETAG)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    if method != Method::GET
        || !response.status().is_success()
        || !etag.as_deref().is_some_and(strong_etag)
    {
        return Ok(DavResponse {
            status,
            etag,
            body: String::new(),
        });
    }
    if response
        .content_length()
        .is_some_and(|size| size > MAX_BYTES as u64)
    {
        return Err("NATIVE_LIMIT_EXCEEDED: 远端同步文档超过 8 MiB 上限".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "WebDAV 响应读取失败".to_string())?
    {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err("NATIVE_LIMIT_EXCEEDED: 远端同步文档超过 8 MiB 上限".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let body = String::from_utf8(bytes).map_err(|_| "远端同步文档编码无效".to_string())?;
    Ok(DavResponse { status, etag, body })
}

#[tauri::command]
pub async fn sync_webdav_request(
    app: AppHandle,
    url: String,
    username: String,
    password: String,
    method: String,
    body: Option<String>,
    etag: Option<String>,
) -> Result<DavResponse, String> {
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    request(
        url,
        username,
        password,
        method,
        body,
        etag,
        proxy.as_ref(),
        Some(&app),
    )
    .await
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum FingerprintSource {
    File {
        #[serde(rename = "nativePath")]
        native_path: String,
    },
    Folder {
        entries: Vec<FingerprintEntry>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FingerprintEntry {
    relative_path: String,
    native_path: String,
}

fn source_path(data_root: &Path, raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.len() > 4096 {
        return Err("NATIVE_INVALID_DATA: 原文件路径无效".into());
    }
    let root = data_root
        .join("homura-native-sources")
        .canonicalize()
        .map_err(|_| "NATIVE_INVALID_DATA: 原文件目录不可用".to_string())?;
    let candidate = Path::new(raw);
    if candidate
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("NATIVE_SECURITY_LIMIT: 原文件路径包含目录穿越".into());
    }
    let candidate = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        data_root.join(candidate)
    };
    let file = candidate
        .canonicalize()
        .map_err(|_| "NATIVE_INVALID_DATA: 原文件不存在".to_string())?;
    if !file.starts_with(&root) || !file.is_file() {
        return Err("NATIVE_SECURITY_LIMIT: 原文件路径不在存档目录内".into());
    }
    Ok(file)
}

fn file_digest(path: PathBuf) -> Result<String, String> {
    let mut file =
        File::open(path).map_err(|_| "NATIVE_INVALID_DATA: 原文件无法读取".to_string())?;
    let expected = file
        .metadata()
        .map_err(|_| "NATIVE_INVALID_DATA: 原文件信息不可用".to_string())?;
    if expected.len() > MAX_SOURCE_BYTES {
        return Err("NATIVE_LIMIT_EXCEEDED: 原文件超过 16 GiB 上限".into());
    }
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut read_bytes = 0u64;
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| "NATIVE_INVALID_DATA: 原文件读取失败".to_string())?;
        if read == 0 {
            break;
        }
        read_bytes += read as u64;
        if read_bytes > MAX_SOURCE_BYTES {
            return Err("NATIVE_LIMIT_EXCEEDED: 原文件超过 16 GiB 上限".into());
        }
        hasher.update(&buffer[..read]);
    }
    let actual = file
        .metadata()
        .map_err(|_| "NATIVE_INVALID_DATA: 原文件信息不可用".to_string())?;
    if read_bytes != expected.len()
        || actual.modified().ok() != expected.modified().ok()
        || actual.len() != expected.len()
    {
        return Err("NATIVE_INVALID_DATA: 计算指纹时原文件已变化".into());
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn fingerprint(data_root: &Path, source: FingerprintSource) -> Result<String, String> {
    let digest = match source {
        FingerprintSource::File { native_path } => {
            file_digest(source_path(data_root, &native_path)?)?
        }
        FingerprintSource::Folder { mut entries } => {
            if entries.is_empty() || entries.len() > 20_000 {
                return Err("NATIVE_LIMIT_EXCEEDED: 图片文件夹条目数量无效".into());
            }
            // JavaScript 默认排序比较 UTF-16 码元，避免非 BMP 文件名在两端顺序不同。
            entries.sort_by(|a, b| {
                a.relative_path
                    .encode_utf16()
                    .cmp(b.relative_path.encode_utf16())
            });
            let mut manifest = Vec::with_capacity(entries.len());
            let mut previous: Option<String> = None;
            for entry in entries {
                if entry.relative_path.is_empty()
                    || entry.relative_path.len() > 4096
                    || entry.relative_path.contains(['\\', '\0'])
                    || entry.relative_path.starts_with('/')
                    || entry
                        .relative_path
                        .split('/')
                        .any(|part| part == "." || part == ".." || part.is_empty())
                    || previous.as_ref() == Some(&entry.relative_path)
                {
                    return Err("NATIVE_INVALID_DATA: 图片文件夹相对路径无效".into());
                }
                previous = Some(entry.relative_path.clone());
                manifest.push((
                    entry.relative_path,
                    file_digest(source_path(data_root, &entry.native_path)?)?,
                ));
            }
            let bytes = serde_json::to_vec(&manifest)
                .map_err(|_| "NATIVE_INVALID_DATA: 图片清单无效".to_string())?;
            format!("{:x}", Sha256::digest(bytes))
        }
    };
    Ok(format!("sha256:{digest}"))
}

#[tauri::command]
pub async fn sync_fingerprint_source(
    app: AppHandle,
    source: FingerprintSource,
) -> Result<String, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    tauri::async_runtime::spawn_blocking(move || fingerprint(&root, source))
        .await
        .map_err(|_| "NATIVE_COMMAND_FAILED: 指纹任务未完成".to_string())?
}

fn validate_credentials_input(creds: &StoredWebDavCredentials) -> Result<(), String> {
    if creds.url.len() > 4096
        || creds.username.len() > 2048
        || creds.password.len() > 32768
        || creds.username.contains([':', '\r', '\n', '\0'])
        || creds.password.contains(['\r', '\n', '\0'])
    {
        return Err("WebDAV 凭据参数无效或超限".into());
    }
    if !creds.url.is_empty() {
        let url = parse_webdav_url(&creds.url)?;
        if url.scheme() == "http"
            && !is_loopback(&url)
            && url
                .host_str()
                .and_then(host_ip)
                .is_some_and(|ip| !is_private(ip))
        {
            return Err("WEBDAV_HTTP_PRIVATE_ONLY".into());
        }
    }
    Ok(())
}

fn import_certificate(encoded: &str) -> Result<String, String> {
    if encoded.len() > MAX_CERTIFICATE_BYTES.div_ceil(3) * 4 {
        return Err("WEBDAV_INVALID_CERTIFICATE".into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "WEBDAV_INVALID_CERTIFICATE")?;
    if bytes.len() > MAX_CERTIFICATE_BYTES {
        return Err("WEBDAV_INVALID_CERTIFICATE".into());
    }
    let certificate =
        CertificateDer::from_pem_slice(&bytes).unwrap_or_else(|_| CertificateDer::from(bytes));
    rustls::RootCertStore::empty()
        .add(certificate.clone())
        .map_err(|_| "WEBDAV_INVALID_CERTIFICATE")?;
    Ok(STANDARD.encode(certificate.as_ref()))
}

fn write_credentials_atomic(root: &Path, creds: &StoredWebDavCredentials) -> Result<(), String> {
    validate_credentials_input(creds)?;
    std::fs::create_dir_all(root).map_err(|_| "无法创建应用数据目录".to_string())?;
    let target = root.join(CREDENTIALS_FILE);
    let temp = root.join(CREDENTIALS_TEMP_FILE);
    let payload = serde_json::to_vec(creds).map_err(|_| "凭据序列化失败".to_string())?;
    if payload.len() > MAX_CREDENTIAL_BYTES {
        return Err("WebDAV 凭据参数无效或超限".into());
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
            .map_err(|_| "无法写入原生凭据临时文件".to_string())?;
        std::io::Write::write_all(&mut file, &payload)
            .map_err(|_| "写入原生凭据失败".to_string())?;
        let _ = file.sync_all();
    }
    std::fs::rename(&temp, &target).map_err(|_| {
        let _ = std::fs::remove_file(&temp);
        "保存原生凭据失败".to_string()
    })
}

fn read_credentials(root: &Path) -> Result<Option<StoredWebDavCredentials>, String> {
    let target = root.join(CREDENTIALS_FILE);
    if !target.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&target).map_err(|_| "读取原生凭据失败".to_string())?;
    if bytes.len() > MAX_CREDENTIAL_BYTES {
        return Err("原生凭据文件超出上限".into());
    }
    let creds: StoredWebDavCredentials =
        serde_json::from_slice(&bytes).map_err(|_| "原生凭据格式损坏".to_string())?;
    validate_credentials_input(&creds)?;
    Ok(Some(creds))
}

fn clear_credentials(root: &Path) -> Result<(), String> {
    for name in [CREDENTIALS_FILE, CREDENTIALS_TEMP_FILE] {
        let path = root.join(name);
        if path.exists() {
            std::fs::remove_file(path).map_err(|_| "清理原生凭据失败".to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn sync_webdav_save_credentials(
    app: AppHandle,
    url: String,
    username: String,
    password: String,
    allow_http: Option<bool>,
    certificate: Option<String>,
    clear_certificate: Option<bool>,
) -> Result<WebDavTrust, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let parsed = if url.is_empty() {
        None
    } else {
        Some(parse_webdav_url(&url)?)
    };
    let mut creds = StoredWebDavCredentials {
        url: parsed.as_ref().map_or_else(String::new, |url| {
            if url.path().ends_with('/') {
                url.to_string()
            } else {
                format!("{url}/")
            }
        }),
        username,
        password,
        allow_http: parsed
            .as_ref()
            .is_some_and(|url| url.scheme() == "http" && !is_loopback(url))
            && allow_http.unwrap_or(false),
        certificate: None,
    };
    validate_credentials_input(&creds)?;
    let https = parsed.as_ref().is_some_and(|url| url.scheme() == "https");
    if https {
        creds.certificate = certificate.as_deref().map(import_certificate).transpose()?;
    }
    if parsed.as_ref().is_some_and(|url| {
        !is_loopback(url)
            && (creds.allow_http || https && (creds.certificate.is_some() || is_lan_host(url)))
    }) {
        local_permission(Some(&app), true).await?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = CREDENTIALS_WRITE
            .lock()
            .map_err(|_| "WEBDAV_REQUEST_FAILED")?;
        if https && creds.certificate.is_none() && !clear_certificate.unwrap_or(false) {
            creds.certificate = read_credentials(&root)
                .ok()
                .flatten()
                .filter(|saved| saved.url == creds.url && saved.username == creds.username)
                .and_then(|saved| saved.certificate);
        }
        write_credentials_atomic(&root, &creds)?;
        Ok(WebDavTrust::from(&creds))
    })
    .await
    .map_err(|_| "NATIVE_COMMAND_FAILED: 凭据保存任务未完成".to_string())?
}

#[tauri::command]
pub async fn sync_webdav_load_credentials(
    app: AppHandle,
) -> Result<Option<serde_json::Value>, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let creds = tauri::async_runtime::spawn_blocking(move || read_credentials(&root))
        .await
        .map_err(|_| "NATIVE_COMMAND_FAILED: 凭据读取任务未完成".to_string())??;
    Ok(creds.map(|creds| {
        serde_json::json!({
            "url": creds.url, "username": creds.username, "password": creds.password,
            "allowHttp": creds.allow_http, "hasCertificate": creds.certificate.is_some()
        })
    }))
}

#[tauri::command]
pub async fn sync_webdav_clear_credentials(app: AppHandle) -> Result<(), String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = CREDENTIALS_WRITE
            .lock()
            .map_err(|_| "WEBDAV_REQUEST_FAILED")?;
        clear_credentials(&root)
    })
    .await
    .map_err(|_| "NATIVE_COMMAND_FAILED: 凭据清理任务未完成".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[test]
    fn endpoint_and_etag_reject_unsafe_values() {
        assert!(endpoint("https://dav.example/files/homura-sync-v1.json").is_ok());
        for url in [
            "https://user:pass@dav.example/homura-sync-v1.json",
            "https://dav.example/other.json",
            "https://dav.example/homura-sync-v1.json?q=1",
        ] {
            assert!(endpoint(url).is_err());
        }
        assert!(strong_etag("\"v1\""));
        assert!(strong_etag("7a8b9c0d1e2f"));
        assert!(strong_etag("abc-123_def.456:789+0/="));
        assert!(!strong_etag(""));
        assert!(!strong_etag("*"));
        assert!(!strong_etag("W/\"v1\""));
        assert!(!strong_etag("w/\"v1\""));
        assert!(!strong_etag("W/bare"));
        assert!(!strong_etag("\"unterminated"));
        assert!(!strong_etag("with space"));
        assert!(!strong_etag("a,b"));
        assert!(!strong_etag("\"v1\"\r\nx: 1"));
    }

    #[test]
    fn local_http_requires_approval_for_the_exact_root_and_account() {
        let root = Url::parse("http://192.168.1.10:5000/reader/").unwrap();
        let mut creds: StoredWebDavCredentials = serde_json::from_value(serde_json::json!({
            "url": root.as_str(), "username": "reader", "password": ""
        }))
        .unwrap();
        assert!(scoped_trust(Some(&creds), &root, "reader").is_err());
        creds.allow_http = true;
        assert!(scoped_trust(Some(&creds), &root, "reader")
            .unwrap()
            .is_some());
        assert!(scoped_trust(Some(&creds), &root, "other").is_err());
        for other in [
            "http://192.168.1.10:5000/other/",
            "http://192.168.1.10:5001/reader/",
        ] {
            assert!(scoped_trust(Some(&creds), &Url::parse(other).unwrap(), "reader").is_err());
        }
        let https = Url::parse("https://192.168.1.10:5000/reader/").unwrap();
        assert!(scoped_trust(Some(&creds), &https, "reader")
            .unwrap()
            .is_none());
        assert!(scoped_trust(
            None,
            &Url::parse("http://127.0.0.1:5000/reader/").unwrap(),
            ""
        )
        .is_ok());
    }

    #[test]
    fn local_http_rejects_public_and_link_local_literals_and_invalid_certificates() {
        tauri::async_runtime::block_on(async {
            for host in ["192.168.1.10", "[fd00::1]", "[::ffff:10.0.0.1]"] {
                assert!(
                    resolve_private(&Url::parse(&format!("http://{host}/")).unwrap())
                        .await
                        .is_ok()
                );
            }
            for host in [
                "8.8.8.8",
                "169.254.169.254",
                "[2001:4860::1]",
                "[::ffff:8.8.8.8]",
            ] {
                assert_eq!(
                    resolve_private(&Url::parse(&format!("http://{host}/")).unwrap())
                        .await
                        .unwrap_err(),
                    "WEBDAV_HTTP_PRIVATE_ONLY"
                );
            }
        });
        assert!(import_certificate(&STANDARD.encode(b"not a certificate")).is_err());
        assert!(import_certificate(&STANDARD.encode(vec![0; MAX_CERTIFICATE_BYTES + 1])).is_err());
    }

    #[test]
    fn conditional_put_and_response_limits() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://{}/homura-sync-v1.json",
            listener.local_addr().unwrap()
        );
        let worker = std::thread::spawn(move || {
            for (expected, response) in [
                (
                    "if-none-match: *",
                    &b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"[..],
                ),
                (
                    "if-match: \"v1\"",
                    &b"HTTP/1.1 412 Precondition Failed\r\nETag: W/\"v2\"\r\nContent-Length: 1\r\nConnection: close\r\n\r\n\xff"[..],
                ),
                (
                    "if-match: bare-etag-1",
                    &b"HTTP/1.1 201 Created\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"[..],
                ),
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut lines = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    lines.push_str(&line);
                }
                assert!(lines.to_lowercase().contains(expected));
                stream.write_all(response).unwrap();
            }
        });
        for (etag, expected_status, expected_etag) in [
            (None, 204, None),
            (Some("\"v1\"".into()), 412, Some("W/\"v2\"")),
            (Some("bare-etag-1".into()), 201, None),
        ] {
            let result = tauri::async_runtime::block_on(request(
                url.clone(),
                "".into(),
                "".into(),
                "PUT".into(),
                Some("{}".into()),
                etag,
                None,
                None,
            ))
            .unwrap();
            assert_eq!(result.status, expected_status);
            assert_eq!(result.etag.as_deref(), expected_etag);
            assert!(result.body.is_empty());
        }
        worker.join().unwrap();
        assert!(tauri::async_runtime::block_on(request(
            url,
            "".into(),
            "".into(),
            "PUT".into(),
            Some("x".repeat(MAX_BYTES + 1)),
            None,
            None,
            None,
        ))
        .is_err());
    }

    #[test]
    fn fingerprint_is_streamed_and_scoped() {
        let root =
            std::env::temp_dir().join(format!("homura-sync-fingerprint-{}", std::process::id()));
        let source = root.join("homura-native-sources");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join("a.txt"), b"abc").unwrap();
        let digest = fingerprint(
            &root,
            FingerprintSource::File {
                native_path: "homura-native-sources/a.txt".into(),
            },
        )
        .unwrap();
        assert_eq!(
            digest,
            "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(source_path(&root, "homura-native-sources/../outside").is_err());
        std::fs::write(root.join("outside"), b"secret").unwrap();
        assert!(source_path(&root, root.join("outside").to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("outside"), source.join("link")).unwrap();
            assert!(source_path(&root, "homura-native-sources/link").is_err());
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn folder_fingerprint_matches_javascript_utf16_and_json() {
        let root = std::env::temp_dir().join(format!("homura-sync-folder-{}", std::process::id()));
        let source = root.join("homura-native-sources");
        std::fs::create_dir_all(&source).unwrap();
        let mut entries = Vec::new();
        for (index, (path, content)) in [
            ("😀.jpg", "emoji"),
            ("\u{e000}.jpg", "private"),
            ("中\".jpg", "quote"),
            ("a.jpg", "ascii"),
        ]
        .iter()
        .enumerate()
        {
            let native_path = format!("homura-native-sources/{index}");
            std::fs::write(root.join(&native_path), content.as_bytes()).unwrap();
            entries.push(FingerprintEntry {
                relative_path: (*path).into(),
                native_path,
            });
        }
        assert_eq!(
            fingerprint(&root, FingerprintSource::Folder { entries }).unwrap(),
            "sha256:6c30f67403dfc095959141db9301f36212cdd503f3bc35dd57d818af96b46c1b"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn response_size_is_bounded_and_redirect_is_not_followed() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        for raw in [
            format!("HTTP/1.1 200 OK\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", MAX_BYTES + 1),
            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/secret\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/homura-sync-v1.json", listener.local_addr().unwrap());
            let worker = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                loop { let mut line = String::new(); reader.read_line(&mut line).unwrap(); if line == "\r\n" { break; } }
                stream.write_all(raw.as_bytes()).unwrap();
            });
            let result = tauri::async_runtime::block_on(request(url, "".into(), "".into(), "GET".into(), None, None, None, None));
            match result {
                Ok(response) => assert_eq!(response.status, 302),
                Err(error) => assert!(error.starts_with("NATIVE_LIMIT_EXCEEDED")),
            }
            worker.join().unwrap();
        }
    }

    #[test]
    fn routes_https_through_resolved_proxy_and_bypasses_loopback() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        let proxy_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        proxy_listener.set_nonblocking(true).unwrap();
        let stop_proxy = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_proxy_worker = stop_proxy.clone();
        let proxy_worker = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            loop {
                match proxy_listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).unwrap();
                        let mut reader = BufReader::new(stream.try_clone().unwrap());
                        let mut request_line = String::new();
                        reader.read_line(&mut request_line).unwrap();
                        loop {
                            let mut line = String::new();
                            reader.read_line(&mut line).unwrap();
                            if line == "\r\n" || line.is_empty() {
                                break;
                            }
                        }
                        stream
                            .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .unwrap();
                        return Some(request_line);
                    }
                    Err(error)
                        if error.kind() == std::io::ErrorKind::WouldBlock
                            && !stop_proxy_worker.load(std::sync::atomic::Ordering::Relaxed)
                            && std::time::Instant::now() < deadline =>
                    {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Err(_) => return None,
                }
            }
        });

        let proxy = crate::android_proxy::format_proxy("127.0.0.1", proxy_port, &[]).unwrap();
        let proxied = tauri::async_runtime::block_on(request(
            "https://dav.example/homura-sync-v1.json".into(),
            "".into(),
            "".into(),
            "GET".into(),
            None,
            None,
            Some(&proxy),
            None,
        ));
        assert!(proxied.is_err());
        stop_proxy.store(true, std::sync::atomic::Ordering::Relaxed);
        let connect_line = proxy_worker
            .join()
            .unwrap()
            .expect("proxy did not receive CONNECT");
        assert!(connect_line.starts_with("CONNECT dav.example:443 HTTP/1.1"));

        let origin_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin_url = format!(
            "http://{}/homura-sync-v1.json",
            origin_listener.local_addr().unwrap()
        );
        origin_listener.set_nonblocking(true).unwrap();
        let stop_origin = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_origin_worker = stop_origin.clone();
        let origin_worker = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            loop {
                match origin_listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).unwrap();
                        let mut reader = BufReader::new(stream.try_clone().unwrap());
                        loop {
                            let mut line = String::new();
                            reader.read_line(&mut line).unwrap();
                            if line == "\r\n" || line.is_empty() {
                                break;
                            }
                        }
                        stream
                            .write_all(
                                b"HTTP/1.1 200 OK\r\nETag: \"v1\"\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
                            )
                            .unwrap();
                        return true;
                    }
                    Err(error)
                        if error.kind() == std::io::ErrorKind::WouldBlock
                            && !stop_origin_worker.load(std::sync::atomic::Ordering::Relaxed)
                            && std::time::Instant::now() < deadline =>
                    {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Err(_) => return false,
                }
            }
        });

        let dead_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = dead_listener.local_addr().unwrap().port();
        drop(dead_listener);
        let dead_proxy = crate::android_proxy::format_proxy("127.0.0.1", dead_port, &[]).unwrap();
        let direct = tauri::async_runtime::block_on(request(
            origin_url,
            "".into(),
            "".into(),
            "GET".into(),
            None,
            None,
            Some(&dead_proxy),
            None,
        ));
        stop_origin.store(true, std::sync::atomic::Ordering::Relaxed);
        let direct = direct.unwrap();
        assert_eq!(direct.status, 200);
        assert_eq!(direct.body, "{}");
        assert!(origin_worker.join().unwrap());
    }
}
