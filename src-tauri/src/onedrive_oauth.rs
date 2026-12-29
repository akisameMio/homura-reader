/* ============================================================================
HOMURA · OneDrive OAuth 2.0（Global /common Public Client + PKCE）
----------------------------------------------------------------------------
使用 Microsoft Entra ID 公共客户端（无 client_secret、无服务账号）与最小权限
分步授权：首次登录仅请求 Files.Read User.Read offline_access；个人版账号开启
应用空间元数据同步时再增量请求 Files.ReadWrite.AppFolder（走 /consumers 与
login_hint）。桌面与 Android 统一通过临时 127.0.0.1 回环端口承接授权码，
Refresh Token 仅存入应用私有凭据文件（0o600 原子写），Access Token 仅驻留内存。
========================================================================== */

use base64::{engine::general_purpose::STANDARD, engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{header, Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex as AsyncMutex};
#[cfg(target_os = "android")]
use webpki_root_certs::TLS_SERVER_ROOT_CERTS;

use crate::gdrive_oauth::{
    generate_random_urlsafe, html_escape, sanitize_hex_color, CallbackLang, CallbackTheme,
    ANDROID_RETURN_SCHEME, FLOWER_PATH, NEXT_SESSION_ID,
};

// 维护者可在此处填入官方 Entra ID 公共客户端 ID（UUID），或通过构建期环境变量
// HOMURA_ONEDRIVE_CLIENT_ID / 本地 gitignore 的 .homura-onedrive.json 注入。
const DEFAULT_PUBLIC_CLIENT_ID: &str = "";
const BUILTIN_ONEDRIVE_RAW: &str =
    include_str!(concat!(env!("OUT_DIR"), "/homura-onedrive-builtin.txt"));

const CREDENTIALS_FILE: &str = "homura-onedrive-credentials.json";
const CREDENTIALS_TEMP_FILE: &str = ".homura-onedrive-credentials.json.tmp";
const AVATAR_CACHE_FILE: &str = "homura-onedrive-avatar.json";
const AVATAR_CACHE_TEMP_FILE: &str = ".homura-onedrive-avatar.json.tmp";
const MAX_AVATAR_BYTES: usize = 256 * 1024;
const MAX_AVATAR_CACHE_FILE_BYTES: usize = 512 * 1024;
const MAX_CREDENTIAL_BYTES: usize = 64 * 1024;
const MAX_CALLBACK_REQUEST_BYTES: usize = 16 * 1024;
const OAUTH_TIMEOUT_SECS: u64 = 180;
const ACCESS_TOKEN_SAFETY_MARGIN: Duration = Duration::from_secs(60);

pub(crate) const ONEDRIVE_STATUS_UPDATED_EVENT: &str = "onedrive-status-updated";

const AUTHORITY_COMMON: &str = "common";
const AUTHORITY_CONSUMERS: &str = "consumers";

const COMMON_AUTH_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const COMMON_TOKEN_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const CONSUMERS_AUTH_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize";
const CONSUMERS_TOKEN_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";

const INITIAL_SCOPE: &str = "Files.Read User.Read offline_access";
const APPFOLDER_SCOPE: &str = "Files.Read Files.ReadWrite.AppFolder User.Read offline_access";
const APPFOLDER_SCOPE_NAME: &str = "Files.ReadWrite.AppFolder";

pub(crate) const GRAPH_ME_URL: &str =
    "https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName";
pub(crate) const GRAPH_DRIVE_URL: &str =
    "https://graph.microsoft.com/v1.0/me/drive?$select=id,driveType,quota";
const GRAPH_PHOTO_URL: &str = "https://graph.microsoft.com/v1.0/me/photo/$value";

pub(crate) const TOKEN_INVALID_PREFIX: &str = "ONEDRIVE_TOKEN_INVALID: ";
pub(crate) const BUSINESS_APPDATA_UNSUPPORTED_ERR: &str =
    "ONEDRIVE_BUSINESS_APPDATA_UNSUPPORTED: 工作/学校账号不支持独立应用空间同步";

static CREDENTIALS_WRITE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredOneDriveCredentials {
    #[serde(default)]
    pub(crate) client_id: String,
    #[serde(default)]
    pub(crate) using_builtin: bool,
    #[serde(default)]
    pub(crate) authority: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) account_email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) account_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) drive_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) drive_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) storage_limit: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) storage_usage: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) root_folder_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) root_folder_drive_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) root_folder_name: Option<String>,
    #[serde(default)]
    pub(crate) has_app_folder_scope: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveAuthStatus {
    pub configured: bool,
    pub authorized: bool,
    pub client_id_hint: String,
    pub using_builtin: bool,
    pub has_builtin: bool,
    pub account_id: Option<String>,
    pub account_email: Option<String>,
    pub account_name: Option<String>,
    pub account_avatar: Option<String>,
    pub drive_id: Option<String>,
    pub drive_type: Option<String>,
    pub storage_limit: Option<u64>,
    pub storage_usage: Option<u64>,
    pub root_folder_id: Option<String>,
    pub root_folder_drive_id: Option<String>,
    pub root_folder_name: Option<String>,
    pub token_invalid: bool,
    pub has_app_folder_scope: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveOAuthStart {
    pub session_id: u64,
    pub auth_url: String,
}

struct ActiveOAuthSession {
    session_id: u64,
    cancel_tx: Option<oneshot::Sender<()>>,
    result_rx: Option<oneshot::Receiver<Result<OneDriveAuthStatus, String>>>,
}

#[derive(Default)]
struct CachedToken {
    token: Option<(String, Instant)>,
    invalid: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct CachedDownloadUrl {
    pub(crate) url: String,
    pub(crate) total_size: Option<u64>,
    pub(crate) version_key: Option<String>,
    pub(crate) fetched_at: Instant,
}

#[derive(Default)]
pub struct OneDriveState {
    cached: Mutex<CachedToken>,
    refresh_lock: AsyncMutex<()>,
    active_oauth: AsyncMutex<Option<ActiveOAuthSession>>,
    download_urls: Mutex<HashMap<(String, String), CachedDownloadUrl>>,
}

impl OneDriveState {
    pub(crate) fn set_token(&self, token: String, expires_in_secs: u64) {
        let ttl = Duration::from_secs(expires_in_secs.max(120));
        let deadline = Instant::now() + ttl.saturating_sub(ACCESS_TOKEN_SAFETY_MARGIN);
        let mut guard = self.cached.lock().unwrap_or_else(|e| e.into_inner());
        guard.token = Some((token, deadline));
        guard.invalid = false;
    }

    pub(crate) fn clear_token(&self) {
        let mut guard = self.cached.lock().unwrap_or_else(|e| e.into_inner());
        guard.token = None;
        guard.invalid = false;
        self.clear_download_urls();
    }

    pub(crate) fn mark_invalid(&self) {
        let mut guard = self.cached.lock().unwrap_or_else(|e| e.into_inner());
        guard.token = None;
        guard.invalid = true;
    }

    pub(crate) fn is_invalid(&self) -> bool {
        self.cached
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .invalid
    }

    fn get_cached_token(&self) -> Option<String> {
        let guard = self.cached.lock().unwrap_or_else(|e| e.into_inner());
        let (token, deadline) = guard.token.as_ref()?;
        (Instant::now() < *deadline).then(|| token.clone())
    }

    pub(crate) fn get_download_url(
        &self,
        drive_key: &str,
        item_id: &str,
        ttl: Duration,
    ) -> Option<CachedDownloadUrl> {
        let guard = self.download_urls.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard.get(&(drive_key.to_string(), item_id.to_string()))?;
        (entry.fetched_at.elapsed() < ttl).then(|| entry.clone())
    }

    pub(crate) fn put_download_url(&self, drive_key: &str, item_id: &str, entry: CachedDownloadUrl) {
        let mut guard = self.download_urls.lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= 256 {
            guard.retain(|_, v| v.fetched_at.elapsed() < Duration::from_secs(40 * 60));
        }
        guard.insert((drive_key.to_string(), item_id.to_string()), entry);
    }

    pub(crate) fn invalidate_download_url(&self, drive_key: &str, item_id: &str) {
        let mut guard = self.download_urls.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(&(drive_key.to_string(), item_id.to_string()));
    }

    pub(crate) fn clear_download_urls(&self) {
        let mut guard = self.download_urls.lock().unwrap_or_else(|e| e.into_inner());
        guard.clear();
    }
}

fn client_id_hint(client_id: &str) -> String {
    let trimmed = client_id.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.len() <= 16 {
        return trimmed.to_string();
    }
    let prefix = &trimmed[..8];
    let suffix = &trimmed[trimmed.len().saturating_sub(8)..];
    format!("{prefix}…{suffix}")
}

fn validate_client_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if id.is_empty()
        || id.len() > 256
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err("ONEDRIVE_INVALID_CLIENT: Client ID 格式无效".into());
    }
    Ok(id.to_string())
}

fn parse_builtin_client_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with('{') {
        let parsed: serde_json::Value = serde_json::from_str(trimmed).ok()?;
        let id = parsed
            .get("clientId")
            .or_else(|| parsed.get("client_id"))
            .and_then(|v| v.as_str())?;
        return validate_client_id(id).ok();
    }
    validate_client_id(trimmed).ok()
}

fn builtin_client_id() -> Option<String> {
    if let Some(id) = parse_builtin_client_id(BUILTIN_ONEDRIVE_RAW) {
        return Some(id);
    }
    // 开发期直接放入或修改本地 .homura-onedrive.json 时避免必须清缓存重跑 build.rs。
    #[cfg(debug_assertions)]
    {
        let local_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.homura-onedrive.json");
        if let Ok(raw) = std::fs::read_to_string(local_path) {
            if let Some(id) = parse_builtin_client_id(&raw) {
                return Some(id);
            }
        }
    }
    parse_builtin_client_id(DEFAULT_PUBLIC_CLIENT_ID)
}

fn is_business_drive_type(drive_type: Option<&str>) -> bool {
    drive_type.is_some_and(|t| t.eq_ignore_ascii_case("business"))
}

fn scope_contains_app_folder(scope: &str) -> bool {
    scope.split_whitespace().any(|item| {
        let short = item.rsplit('/').next().unwrap_or(item);
        short.eq_ignore_ascii_case(APPFOLDER_SCOPE_NAME)
    })
}

fn effective_authority(creds: &StoredOneDriveCredentials) -> &'static str {
    if creds.authority == AUTHORITY_CONSUMERS || creds.has_app_folder_scope {
        AUTHORITY_CONSUMERS
    } else {
        AUTHORITY_COMMON
    }
}

fn token_url_for_authority(authority: &str) -> &'static str {
    if authority == AUTHORITY_CONSUMERS {
        CONSUMERS_TOKEN_URL
    } else {
        COMMON_TOKEN_URL
    }
}

fn is_token_invalid_error(err: &str) -> bool {
    err.starts_with(TOKEN_INVALID_PREFIX)
}

pub(crate) fn status_from_creds(
    creds: Option<&StoredOneDriveCredentials>,
    token_invalid: bool,
) -> OneDriveAuthStatus {
    status_from_creds_with_avatar(creds, token_invalid, None)
}

pub(crate) fn status_from_creds_with_avatar(
    creds: Option<&StoredOneDriveCredentials>,
    token_invalid: bool,
    account_avatar: Option<String>,
) -> OneDriveAuthStatus {
    let has_builtin = builtin_client_id().is_some();
    let Some(creds) = creds else {
        return OneDriveAuthStatus {
            configured: false,
            authorized: false,
            client_id_hint: String::new(),
            using_builtin: false,
            has_builtin,
            account_id: None,
            account_email: None,
            account_name: None,
            account_avatar: None,
            drive_id: None,
            drive_type: None,
            storage_limit: None,
            storage_usage: None,
            root_folder_id: None,
            root_folder_drive_id: None,
            root_folder_name: None,
            token_invalid: false,
            has_app_folder_scope: false,
        };
    };
    let configured = !creds.client_id.trim().is_empty();
    let authorized = configured && creds.refresh_token.as_deref().is_some_and(|t| !t.is_empty());
    let safe_avatar = if authorized {
        account_avatar
            .as_deref()
            .and_then(sanitize_avatar_data_url)
            .map(str::to_string)
    } else {
        None
    };
    OneDriveAuthStatus {
        configured,
        authorized,
        client_id_hint: client_id_hint(&creds.client_id),
        using_builtin: configured && creds.using_builtin,
        has_builtin,
        account_id: creds.account_id.clone(),
        account_email: creds.account_email.clone(),
        account_name: creds.account_name.clone(),
        account_avatar: safe_avatar,
        drive_id: if authorized { creds.drive_id.clone() } else { None },
        drive_type: if authorized { creds.drive_type.clone() } else { None },
        storage_limit: if authorized { creds.storage_limit } else { None },
        storage_usage: if authorized { creds.storage_usage } else { None },
        root_folder_id: creds.root_folder_id.clone(),
        root_folder_drive_id: creds.root_folder_drive_id.clone(),
        root_folder_name: creds.root_folder_name.clone(),
        token_invalid: authorized && token_invalid,
        has_app_folder_scope: authorized && creds.has_app_folder_scope,
    }
}

pub(crate) fn status_for_root(
    root: &Path,
    creds: Option<&StoredOneDriveCredentials>,
    token_invalid: bool,
) -> OneDriveAuthStatus {
    let avatar = creds
        .and_then(|c| c.account_id.as_deref())
        .and_then(|id| read_cached_avatar(root, id));
    status_from_creds_with_avatar(creds, token_invalid, avatar)
}

pub(crate) fn build_graph_client(
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
    timeout_secs: u64,
) -> Result<Client, String> {
    let mut builder = Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("HOMURA/", env!("CARGO_PKG_VERSION")));
    builder = match proxy {
        Some(proxy) => builder.proxy(
            proxy
                .to_reqwest_proxy()
                .map_err(|_| "ONEDRIVE_NETWORK: 代理配置无效".to_string())?,
        ),
        None => {
            #[cfg(test)]
            let builder = builder.no_proxy();
            builder
        }
    };
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(
        TLS_SERVER_ROOT_CERTS
            .iter()
            .map(|certificate| reqwest::Certificate::from_der(certificate.as_ref()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "ONEDRIVE_NETWORK: TLS 初始化失败".to_string())?,
    );
    builder
        .build()
        .map_err(|_| "ONEDRIVE_NETWORK: 网络初始化失败".to_string())
}

pub(crate) fn classify_reqwest_error(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        return "ONEDRIVE_TIMEOUT";
    }
    let mut source = std::error::Error::source(&error);
    while let Some(cause) = source {
        let io_error = cause.downcast_ref::<io::Error>();
        if io_error.is_some_and(|inner| inner.kind() == io::ErrorKind::ConnectionRefused) {
            return "ONEDRIVE_NETWORK";
        }
        source = io_error
            .and_then(io::Error::get_ref)
            .map(|inner| inner as &dyn std::error::Error)
            .or_else(|| cause.source());
    }
    "ONEDRIVE_NETWORK"
}

fn encode_form_body(pairs: &[(&str, &str)]) -> Result<String, String> {
    let url = Url::parse_with_params("https://login.microsoftonline.com/", pairs)
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED: 表单编码失败".to_string())?;
    Ok(url.query().unwrap_or_default().to_string())
}

fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn validate_credentials_record(creds: &StoredOneDriveCredentials) -> Result<(), String> {
    if !creds.client_id.is_empty() {
        validate_client_id(&creds.client_id)?;
    }
    if let Some(token) = creds.refresh_token.as_deref() {
        if token.len() > 16 * 1024 || token.chars().any(|c| c.is_control()) {
            return Err("ONEDRIVE_INVALID_CREDENTIALS: 凭据格式无效".into());
        }
    }
    if let Some(folder_id) = creds.root_folder_id.as_deref() {
        if !crate::onedrive_books::valid_folder_id(folder_id) {
            return Err("ONEDRIVE_INVALID_CREDENTIALS: 根目录 ID 无效".into());
        }
    }
    if let Some(drive_id) = creds.root_folder_drive_id.as_deref() {
        if !crate::onedrive_books::valid_drive_id(drive_id) {
            return Err("ONEDRIVE_INVALID_CREDENTIALS: 根目录驱动器 ID 无效".into());
        }
    }
    Ok(())
}

pub(crate) fn read_credentials(root: &Path) -> Result<Option<StoredOneDriveCredentials>, String> {
    let target = root.join(CREDENTIALS_FILE);
    if !target.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&target).map_err(|_| "读取 OneDrive 凭据失败".to_string())?;
    if bytes.len() > MAX_CREDENTIAL_BYTES {
        return Err("OneDrive 凭据文件超出上限".into());
    }
    let creds: StoredOneDriveCredentials =
        serde_json::from_slice(&bytes).map_err(|_| "OneDrive 凭据格式损坏".to_string())?;
    validate_credentials_record(&creds)?;
    Ok(Some(creds))
}

pub(crate) fn write_credentials_atomic(
    root: &Path,
    creds: &StoredOneDriveCredentials,
) -> Result<(), String> {
    validate_credentials_record(creds)?;
    std::fs::create_dir_all(root).map_err(|_| "无法创建应用数据目录".to_string())?;
    let target = root.join(CREDENTIALS_FILE);
    let temp = root.join(CREDENTIALS_TEMP_FILE);
    let payload = serde_json::to_vec(creds).map_err(|_| "凭据序列化失败".to_string())?;
    if payload.len() > MAX_CREDENTIAL_BYTES {
        return Err("OneDrive 凭据超出上限".into());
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
            .map_err(|_| "无法写入 OneDrive 凭据临时文件".to_string())?;
        std::io::Write::write_all(&mut file, &payload)
            .map_err(|_| "写入 OneDrive 凭据失败".to_string())?;
        let _ = file.sync_all();
    }
    std::fs::rename(&temp, &target).map_err(|_| {
        let _ = std::fs::remove_file(&temp);
        "保存 OneDrive 凭据失败".to_string()
    })
}

fn clear_avatar_files(root: &Path) {
    for name in [AVATAR_CACHE_FILE, AVATAR_CACHE_TEMP_FILE] {
        let path = root.join(name);
        if path.exists() {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn clear_credentials_files(root: &Path) -> Result<(), String> {
    for name in [CREDENTIALS_FILE, CREDENTIALS_TEMP_FILE] {
        let path = root.join(name);
        if path.exists() {
            std::fs::remove_file(path).map_err(|_| "清理 OneDrive 凭据失败".to_string())?;
        }
    }
    clear_avatar_files(root);
    Ok(())
}

pub(crate) fn update_credentials<F>(
    app: &AppHandle,
    updater: F,
) -> Result<StoredOneDriveCredentials, String>
where
    F: FnOnce(Option<StoredOneDriveCredentials>) -> Result<StoredOneDriveCredentials, String>,
{
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let _guard = CREDENTIALS_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let current = read_credentials(&root)?;
    let next = updater(current)?;
    write_credentials_atomic(&root, &next)?;
    Ok(next)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredOneDriveAvatar {
    account_id: String,
    data_url: String,
}

fn sanitize_avatar_data_url(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_AVATAR_CACHE_FILE_BYTES {
        return None;
    }
    let rest = [
        "data:image/jpeg;base64,",
        "data:image/png;base64,",
        "data:image/webp;base64,",
        "data:image/gif;base64,",
    ]
    .iter()
    .find_map(|prefix| trimmed.strip_prefix(prefix))?;
    if rest.is_empty() {
        return None;
    }
    let valid_b64 = rest
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='));
    valid_b64.then_some(trimmed)
}

fn read_cached_avatar(root: &Path, account_id: &str) -> Option<String> {
    let path = root.join(AVATAR_CACHE_FILE);
    if !path.exists() {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    if bytes.len() > MAX_AVATAR_CACHE_FILE_BYTES {
        return None;
    }
    let record: StoredOneDriveAvatar = serde_json::from_slice(&bytes).ok()?;
    if record.account_id != account_id {
        return None;
    }
    sanitize_avatar_data_url(&record.data_url).map(str::to_string)
}

fn write_cached_avatar_atomic(root: &Path, record: &StoredOneDriveAvatar) -> Result<(), String> {
    if sanitize_avatar_data_url(&record.data_url).is_none() {
        return Err("ONEDRIVE_INVALID_AVATAR".into());
    }
    let payload = serde_json::to_vec(record).map_err(|_| "头像缓存序列化失败".to_string())?;
    if payload.len() > MAX_AVATAR_CACHE_FILE_BYTES {
        return Err("ONEDRIVE_INVALID_AVATAR".into());
    }
    let _guard = CREDENTIALS_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    std::fs::create_dir_all(root).map_err(|_| "无法创建应用数据目录".to_string())?;
    let target = root.join(AVATAR_CACHE_FILE);
    let temp = root.join(AVATAR_CACHE_TEMP_FILE);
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
            .map_err(|_| "无法写入头像缓存临时文件".to_string())?;
        std::io::Write::write_all(&mut file, &payload)
            .map_err(|_| "写入头像缓存失败".to_string())?;
        let _ = file.sync_all();
    }
    std::fs::rename(&temp, &target).map_err(|_| {
        let _ = std::fs::remove_file(&temp);
        "保存头像缓存失败".to_string()
    })
}

fn validate_avatar_response_mime(content_type: &str) -> Option<&'static str> {
    let mime = content_type.split(';').next()?.trim().to_ascii_lowercase();
    match mime.as_str() {
        "image/jpeg" => Some("image/jpeg"),
        "image/png" => Some("image/png"),
        "image/webp" => Some("image/webp"),
        "image/gif" => Some("image/gif"),
        _ => None,
    }
}

async fn fetch_avatar_data_url(client: &Client, access_token: &str) -> Result<Option<String>, ()> {
    let mut resp = client
        .get(GRAPH_PHOTO_URL)
        .bearer_auth(access_token)
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|_| ())?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if resp.status() != reqwest::StatusCode::OK {
        return Err(());
    }
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .ok_or(())?;
    let mime = validate_avatar_response_mime(content_type).ok_or(())?;
    if let Some(len) = resp.content_length() {
        if len == 0 || len > MAX_AVATAR_BYTES as u64 {
            return Err(());
        }
    }
    let mut bytes = Vec::with_capacity(16 * 1024);
    while let Some(chunk) = resp.chunk().await.map_err(|_| ())? {
        if bytes.len().saturating_add(chunk.len()) > MAX_AVATAR_BYTES {
            return Err(());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Ok(None);
    }
    let data_url = format!("data:{mime};base64,{}", STANDARD.encode(&bytes));
    Ok(sanitize_avatar_data_url(&data_url).map(str::to_string))
}

pub(crate) async fn refresh_cached_avatar(
    app: &AppHandle,
    client: &Client,
    account_id: &str,
    access_token: &str,
) -> Option<String> {
    let root = app.path().app_data_dir().ok()?;
    match fetch_avatar_data_url(client, access_token).await {
        Ok(Some(data_url)) => {
            let record = StoredOneDriveAvatar {
                account_id: account_id.to_string(),
                data_url: data_url.clone(),
            };
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let _ = write_cached_avatar_atomic(&root, &record);
            })
            .await;
            Some(data_url)
        }
        Ok(None) => {
            let _ = tauri::async_runtime::spawn_blocking(move || {
                clear_avatar_files(&root);
            })
            .await;
            None
        }
        Err(()) => {
            let account_id = account_id.to_string();
            tauri::async_runtime::spawn_blocking(move || read_cached_avatar(&root, &account_id))
                .await
                .ok()
                .flatten()
        }
    }
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    scope: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphUser {
    id: Option<String>,
    display_name: Option<String>,
    mail: Option<String>,
    user_principal_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphDriveQuota {
    total: Option<u64>,
    used: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphDrive {
    id: Option<String>,
    drive_type: Option<String>,
    quota: Option<GraphDriveQuota>,
}

pub(crate) struct OneDriveAccountProfile {
    pub(crate) account_id: String,
    pub(crate) account_email: Option<String>,
    pub(crate) account_name: Option<String>,
    pub(crate) drive_id: String,
    pub(crate) drive_type: Option<String>,
    pub(crate) storage_limit: Option<u64>,
    pub(crate) storage_usage: Option<u64>,
}

fn map_graph_http_error(status: u16) -> String {
    match status {
        401 => "ONEDRIVE_UNAUTHORIZED".into(),
        403 => "ONEDRIVE_FORBIDDEN".into(),
        404 => "ONEDRIVE_NOT_FOUND".into(),
        429 | 503 => "ONEDRIVE_RATE_LIMIT".into(),
        _ => format!("ONEDRIVE_HTTP_{status}"),
    }
}

pub(crate) async fn fetch_account_profile(
    client: &Client,
    access_token: &str,
) -> Result<OneDriveAccountProfile, String> {
    let me_resp = client
        .get(GRAPH_ME_URL)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(classify_reqwest_error)?;
    let me_status = me_resp.status().as_u16();
    if !(200..300).contains(&me_status) {
        return Err(map_graph_http_error(me_status));
    }
    let me_bytes = me_resp.bytes().await.map_err(classify_reqwest_error)?;
    let user: GraphUser =
        serde_json::from_slice(&me_bytes).map_err(|_| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
    let account_id = user
        .id
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
    let account_email = user
        .mail
        .filter(|s| !s.trim().is_empty())
        .or_else(|| user.user_principal_name.filter(|s| !s.trim().is_empty()));
    let account_name = user.display_name.filter(|s| !s.trim().is_empty());

    let drive_resp = client
        .get(GRAPH_DRIVE_URL)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(classify_reqwest_error)?;
    let drive_status = drive_resp.status().as_u16();
    if !(200..300).contains(&drive_status) {
        return Err(map_graph_http_error(drive_status));
    }
    let drive_bytes = drive_resp.bytes().await.map_err(classify_reqwest_error)?;
    let drive: GraphDrive =
        serde_json::from_slice(&drive_bytes).map_err(|_| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
    let drive_id = drive
        .id
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
    let drive_type = drive
        .drive_type
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let (storage_limit, storage_usage) = match drive.quota {
        Some(q) => (q.total, q.used),
        None => (None, None),
    };

    Ok(OneDriveAccountProfile {
        account_id,
        account_email,
        account_name,
        drive_id,
        drive_type,
        storage_limit,
        storage_usage,
    })
}

fn classify_token_error(status: u16, error_code: Option<&str>, is_refresh: bool) -> String {
    if is_refresh {
        if matches!(
            error_code,
            Some("invalid_grant" | "interaction_required" | "invalid_token" | "unauthorized_client")
        ) || status == 401
            || (status == 400 && error_code != Some("temporarily_unavailable"))
        {
            return format!("{TOKEN_INVALID_PREFIX}登录状态已失效，请重新登录 Microsoft 账号");
        }
    } else if error_code == Some("invalid_grant") {
        return "ONEDRIVE_AUTH_EXPIRED: 授权码已过期或无效，请重试".into();
    } else if matches!(error_code, Some("invalid_client" | "unauthorized_client")) {
        return "ONEDRIVE_INVALID_CLIENT: 客户端 ID 无效或未启用公共客户端流".into();
    }
    if status == 429 || status == 503 || error_code == Some("temporarily_unavailable") {
        return "ONEDRIVE_RATE_LIMIT".into();
    }
    format!("ONEDRIVE_OAUTH_FAILED_{status}")
}

async fn exchange_token(
    client: &Client,
    token_url: &str,
    pairs: &[(&str, &str)],
    is_refresh: bool,
) -> Result<TokenResponse, String> {
    let body = encode_form_body(pairs)?;
    let response = client
        .post(token_url)
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(classify_reqwest_error)?;
    let status = response.status().as_u16();
    let body_bytes = response.bytes().await.unwrap_or_default();
    let payload: TokenResponse = serde_json::from_slice(&body_bytes).unwrap_or(TokenResponse {
        access_token: None,
        refresh_token: None,
        expires_in: None,
        scope: None,
        error: None,
    });
    if !(200..300).contains(&status) {
        return Err(classify_token_error(
            status,
            payload.error.as_deref(),
            is_refresh,
        ));
    }
    Ok(payload)
}

fn emit_current_status(app: &AppHandle, state: &OneDriveState) {
    let Ok(root) = app.path().app_data_dir() else {
        return;
    };
    let creds = read_credentials(&root).ok().flatten();
    let status = status_for_root(&root, creds.as_ref(), state.is_invalid());
    let _ = app.emit(ONEDRIVE_STATUS_UPDATED_EVENT, &status);
}

pub(crate) async fn get_valid_access_token(
    app: &AppHandle,
    state: &OneDriveState,
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
    force_refresh: bool,
) -> Result<String, String> {
    if !force_refresh {
        if let Some(token) = state.get_cached_token() {
            return Ok(token);
        }
    }
    let _refresh_guard = state.refresh_lock.lock().await;
    if !force_refresh {
        if let Some(token) = state.get_cached_token() {
            return Ok(token);
        }
    }
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let creds = tauri::async_runtime::spawn_blocking(move || read_credentials(&root))
        .await
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())??
        .ok_or_else(|| "ONEDRIVE_NOT_AUTHORIZED".to_string())?;
    let refresh_token = creds
        .refresh_token
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "ONEDRIVE_NOT_AUTHORIZED".to_string())?;
    let authority = effective_authority(&creds);
    let scope = if creds.has_app_folder_scope {
        APPFOLDER_SCOPE
    } else {
        INITIAL_SCOPE
    };
    let client = build_graph_client(proxy, 30)?;
    let params = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("client_id", creds.client_id.as_str()),
        ("scope", scope),
    ];
    match exchange_token(&client, token_url_for_authority(authority), &params, true).await {
        Ok(token_resp) => {
            let access = token_resp
                .access_token
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
            let expires_in = token_resp.expires_in.unwrap_or(3600);
            state.set_token(access.clone(), expires_in);
            let new_refresh = token_resp.refresh_token.filter(|s| !s.is_empty());
            let scope_has_appfolder = token_resp.scope.as_deref().map(scope_contains_app_folder);
            if new_refresh.is_some() || scope_has_appfolder.is_some() {
                let _ = update_credentials(app, |current| {
                    let mut next = current.unwrap_or_else(|| creds.clone());
                    if let Some(refresh) = new_refresh {
                        next.refresh_token = Some(refresh);
                    }
                    if let Some(has_af) = scope_has_appfolder {
                        next.has_app_folder_scope = has_af;
                    }
                    Ok(next)
                });
            }
            Ok(access)
        }
        Err(err) if is_token_invalid_error(&err) => {
            state.mark_invalid();
            emit_current_status(app, state);
            Err(err)
        }
        Err(err) => Err(err),
    }
}

fn parse_callback_query(request_line: &str) -> Result<HashMap<String, String>, String> {
    let target = request_line
        .split_whitespace()
        .nth(1)
        .ok_or("ONEDRIVE_OAUTH_INVALID_CALLBACK")?;
    let url = Url::parse(&format!("http://127.0.0.1{target}"))
        .map_err(|_| "ONEDRIVE_OAUTH_INVALID_CALLBACK")?;
    if url.path() != "/callback" {
        return Err("ONEDRIVE_OAUTH_NOT_CALLBACK".into());
    }
    Ok(url.query_pairs().into_owned().collect())
}

struct CallbackAccount<'a> {
    name: Option<&'a str>,
    email: Option<&'a str>,
    avatar_data_url: Option<&'a str>,
}

fn callback_error_copy(lang: CallbackLang, code: &str) -> (&'static str, &'static str) {
    if code.starts_with("ONEDRIVE_OAUTH_CANCELLED") {
        return match lang {
            CallbackLang::Zh => ("已取消授权", "你已取消 OneDrive 授权，可返回 HOMURA 重新发起连接。"),
            CallbackLang::En => ("Authorization canceled", "You canceled OneDrive authorization. Return to HOMURA to try again."),
            CallbackLang::Ja => ("認証をキャンセルしました", "OneDrive の認証がキャンセルされました。HOMURA に戻ってやり直せます。"),
        };
    }
    if code.starts_with("ONEDRIVE_INVALID_CLIENT") {
        return match lang {
            CallbackLang::Zh => ("客户端配置无效", "请检查 HOMURA 中的 Client ID，并确认已在 Entra ID 启用公共客户端流及回环回调。"),
            CallbackLang::En => ("Invalid client config", "Check your Client ID in HOMURA and verify public client flows are enabled in Entra ID."),
            CallbackLang::Ja => ("クライアント設定が無効です", "HOMURA の Client ID を確認し、Entra ID でパブリッククライアントフローが有効になっていることを確認してください。"),
        };
    }
    if code.starts_with("ONEDRIVE_NO_REFRESH_TOKEN") {
        return match lang {
            CallbackLang::Zh => ("未收到刷新令牌", "Microsoft 未返回刷新令牌，请确认已请求 offline_access 权限后重试。"),
            CallbackLang::En => ("Missing refresh token", "Microsoft did not return a refresh token. Ensure offline_access is granted and try again."),
            CallbackLang::Ja => ("リフレッシュトークンがありません", "Microsoft からリフレッシュトークンが返されませんでした。offline_access の許可を確認して再試行してください。"),
        };
    }
    if code.starts_with("ONEDRIVE_AUTH_EXPIRED") || code.starts_with(TOKEN_INVALID_PREFIX) {
        return match lang {
            CallbackLang::Zh => ("授权已失效", "当前授权码已过期或被使用，请返回 HOMURA 重新发起授权。"),
            CallbackLang::En => ("Authorization expired", "This authorization code has expired. Return to HOMURA and try again."),
            CallbackLang::Ja => ("認証の有効期限が切れました", "認証コードの期限が切れました。HOMURA に戻って再試行してください。"),
        };
    }
    if code.starts_with("ONEDRIVE_TIMEOUT") {
        return match lang {
            CallbackLang::Zh => ("连接 Microsoft 超时", "交换令牌时请求超时，请检查网络或系统代理后返回 HOMURA 重试。"),
            CallbackLang::En => ("Connection timed out", "Timed out while contacting Microsoft. Check your network or proxy and try again."),
            CallbackLang::Ja => ("接続がタイムアウトしました", "Microsoft との通信がタイムアウトしました。ネットワークまたはプロキシを確認して再試行してください。"),
        };
    }
    if code.starts_with("ONEDRIVE_NETWORK") {
        return match lang {
            CallbackLang::Zh => ("网络异常", "无法连接 Microsoft 服务，请检查网络或系统代理后返回 HOMURA 重试。"),
            CallbackLang::En => ("Network error", "Unable to reach Microsoft services. Check your network or proxy and try again."),
            CallbackLang::Ja => ("ネットワークエラー", "Microsoft サービスに接続できませんでした。ネットワークまたはプロキシを確認してください。"),
        };
    }
    if code.starts_with("ONEDRIVE_OAUTH_INVALID_STATE") {
        return match lang {
            CallbackLang::Zh => ("校验参数不匹配", "已安全拒绝本次异常回调，请返回 HOMURA 重新发起授权。"),
            CallbackLang::En => ("Invalid state", "This callback could not be verified and was safely rejected. Please try again from HOMURA."),
            CallbackLang::Ja => ("検証エラー", "コールバックを検証できなかったため拒否しました。HOMURA からやり直してください。"),
        };
    }
    if code.starts_with("ONEDRIVE_OAUTH_INVALID_CALLBACK") {
        return match lang {
            CallbackLang::Zh => ("回调请求无效", "未收到有效的授权码，请返回 HOMURA 重新发起授权。"),
            CallbackLang::En => ("Invalid callback", "No valid authorization code was received. Please try again from HOMURA."),
            CallbackLang::Ja => ("無効なコールバック", "有効な認証コードを受け取れませんでした。HOMURA からやり直してください。"),
        };
    }
    match lang {
        CallbackLang::Zh => ("授权未完成", "连接 OneDrive 时发生错误，请返回 HOMURA 查看详情并重试。"),
        CallbackLang::En => ("Authorization failed", "Could not connect to OneDrive. Return to HOMURA for details and retry."),
        CallbackLang::Ja => ("認証が完了しませんでした", "OneDrive への接続中にエラーが発生しました。HOMURA に戻って詳細を確認してください。"),
    }
}

fn callback_html(
    success: bool,
    title: &str,
    message: &str,
    account: Option<CallbackAccount<'_>>,
    theme: Option<&CallbackTheme>,
    locale_override: Option<&str>,
    is_android: bool,
) -> String {
    let lang = CallbackLang::from_opt(
        locale_override.or_else(|| theme.and_then(|t| t.locale.as_deref())),
    );
    let mode = theme
        .and_then(|t| t.mode.as_deref())
        .filter(|m| matches!(*m, "light" | "dark" | "pure-black"));
    let primary = sanitize_hex_color(theme.and_then(|t| t.primary.as_deref())).unwrap_or("#6C4AB2");
    let on_primary =
        sanitize_hex_color(theme.and_then(|t| t.on_primary.as_deref())).unwrap_or("#FFFFFF");
    let primary_container =
        sanitize_hex_color(theme.and_then(|t| t.primary_container.as_deref())).unwrap_or("#E3DCFF");
    let on_primary_container =
        sanitize_hex_color(theme.and_then(|t| t.on_primary_container.as_deref()))
            .unwrap_or("#240F48");
    let secondary_container =
        sanitize_hex_color(theme.and_then(|t| t.secondary_container.as_deref()))
            .unwrap_or("#E4DFF6");
    let tertiary_container =
        sanitize_hex_color(theme.and_then(|t| t.tertiary_container.as_deref())).unwrap_or("#FFD3E6");
    let canvas_light = if matches!(mode, Some("light")) {
        sanitize_hex_color(theme.and_then(|t| t.canvas.as_deref())).unwrap_or("#F2F1F5")
    } else {
        "#F2F1F5"
    };
    let canvas_dark = if matches!(mode, Some("pure-black")) {
        "#000000"
    } else if matches!(mode, Some("dark")) {
        sanitize_hex_color(theme.and_then(|t| t.canvas.as_deref())).unwrap_or("#111112")
    } else {
        "#111112"
    };

    let data_mode_attr = match mode {
        Some("dark") => " data-mode=\"dark\"",
        Some("pure-black") => " data-mode=\"dark\" data-black=\"pure\"",
        Some("light") => " data-mode=\"light\"",
        _ => "",
    };

    let esc_title = html_escape(title);
    let esc_message = html_escape(message);

    let (close_label, close_hint, manual_close_label, return_label, connected_prefix) = match lang {
        CallbackLang::Zh => (
            "关闭标签页",
            "现在可以安全关闭此标签页",
            "请手动关闭此标签页",
            "返回 HOMURA",
            "已连接账号",
        ),
        CallbackLang::En => (
            "Close tab",
            "You can safely close this tab now",
            "Please close this tab manually",
            "Return to HOMURA",
            "Connected account",
        ),
        CallbackLang::Ja => (
            "タブを閉じる",
            "このタブは安全に閉じることができます",
            "このタブを手動で閉じてください",
            "HOMURA に戻る",
            "連携済みアカウント",
        ),
    };

    let account_chip = if success {
        account
            .and_then(|acc| {
                let name = acc.name.map(str::trim).filter(|s| !s.is_empty());
                let email = acc.email.map(str::trim).filter(|s| !s.is_empty());
                let primary_line = name.or(email)?;
                let avatar_char = primary_line
                    .chars()
                    .next()
                    .map(|c| c.to_uppercase().collect::<String>())
                    .unwrap_or_else(|| "O".to_string());
                let avatar_html = acc
                    .avatar_data_url
                    .and_then(sanitize_avatar_data_url)
                    .map(|url| format!("<img class=\"acct-avatar-img\" src=\"{url}\" alt=\"\" />"))
                    .unwrap_or_else(|| html_escape(&avatar_char));
                let esc_primary = html_escape(primary_line);
                let sub_html = match (name, email) {
                    (Some(_), Some(e)) => {
                        format!("<span class=\"acct-sub\">{}</span>", html_escape(e))
                    }
                    _ => String::new(),
                };
                Some(format!(
                    "<div class=\"acct-chip\" role=\"status\" aria-label=\"{connected_prefix}\"><span class=\"acct-avatar\" aria-hidden=\"true\">{avatar_html}</span><span class=\"acct-copy\"><span class=\"acct-name\">{esc_primary}</span>{sub_html}</span></div>"
                ))
            })
            .unwrap_or_default()
    } else {
        String::new()
    };

    let badge_class = if success { "badge is-ok" } else { "badge is-err" };
    let badge_glyph = if success {
        "<svg class=\"glyph\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M5.5 12.5 10 17l8.5-9.5\"/></svg>"
    } else {
        "<svg class=\"glyph\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M12 7.5v5.5\"/><circle cx=\"12\" cy=\"16.8\" r=\"0.7\" fill=\"currentColor\" stroke=\"none\"/></svg>"
    };

    let actions_html = if is_android {
        let scheme = ANDROID_RETURN_SCHEME;
        let auto_return = if success {
            format!("<script>setTimeout(function(){{try{{window.location.href='{scheme}';}}catch(e){{}}}},220);</script>")
        } else {
            String::new()
        };
        let btn_class = if success { "btn is-primary" } else { "btn is-tonal" };
        format!(
            "<div class=\"actions\"><a class=\"{btn_class}\" href=\"{scheme}\">{return_label}</a></div>{auto_return}"
        )
    } else {
        let hint_html = if success {
            format!("<p class=\"hint\">{close_hint}</p>")
        } else {
            String::new()
        };
        format!(
            "<div class=\"actions\">{hint_html}<button type=\"button\" id=\"close-btn\" class=\"btn is-tonal\">{close_label}</button></div><script>(function(){{var b=document.getElementById('close-btn');if(!b)return;b.addEventListener('click',function(){{try{{window.close();}}catch(e){{}}setTimeout(function(){{b.textContent='{manual_close_label}';b.disabled=true;}},180);}});}})();</script>"
        )
    };

    let flower_path = FLOWER_PATH;
    let favicon_hex = primary.trim_start_matches('#');

    format!(
        r##"<!doctype html><html lang="{html_lang}"{data_mode_attr}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>HOMURA · {esc_title}</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 200'%3E%3Cpath fill='%23{favicon_hex}' d='{flower_path}'/%3E%3C/svg%3E"><style>
:root{{--primary:{primary};--on-primary:{on_primary};--primary-container:{primary_container};--on-primary-container:{on_primary_container};--secondary-container:{secondary_container};--tertiary-container:{tertiary_container};--canvas:{canvas_light};--surface:#FFFFFF;--surface-low:#F8F7FA;--on-surface:#1B1B1F;--on-surface-variant:#5B5864;--outline-variant:#DCD8E4;--err-container:#FFDAD6;--on-err-container:#410002;--deco-flower:color-mix(in oklab,#D9A4B5 80%,var(--tertiary-container));--deco-cloud:color-mix(in oklab,#B9B5E1 80%,var(--primary-container));--deco-opacity:.24;--card-border:transparent;--card-shadow:0 1px 2px -1px rgba(27,27,31,.06),0 8px 24px -8px rgba(27,27,31,.09),0 20px 48px -18px rgba(27,27,31,.08);}}
@media (prefers-color-scheme:dark){{html:not([data-mode="light"]){{--canvas:{canvas_dark};--surface:color-mix(in oklab,#181818 84%,var(--secondary-container));--surface-low:color-mix(in oklab,#202024 82%,var(--secondary-container));--on-surface:#E2E6EC;--on-surface-variant:#B9B7C2;--outline-variant:color-mix(in oklab,#3A3A3A 86%,var(--secondary-container));--err-container:#8C1D18;--on-err-container:#F9DEDC;--deco-opacity:.11;--card-border:color-mix(in oklab,var(--outline-variant) 55%,transparent);--card-shadow:none;}}}}
html[data-mode="dark"]{{--canvas:{canvas_dark};--surface:color-mix(in oklab,#181818 84%,var(--secondary-container));--surface-low:color-mix(in oklab,#202024 82%,var(--secondary-container));--on-surface:#E2E6EC;--on-surface-variant:#B9B7C2;--outline-variant:color-mix(in oklab,#3A3A3A 86%,var(--secondary-container));--err-container:#8C1D18;--on-err-container:#F9DEDC;--deco-opacity:.11;--card-border:color-mix(in oklab,var(--outline-variant) 55%,transparent);--card-shadow:none;}}
html[data-mode="dark"][data-black="pure"]{{--canvas:#000000;--surface:color-mix(in oklab,#000000 72%,#202024);--surface-low:color-mix(in oklab,#000000 58%,#25252A);--card-border:color-mix(in oklab,var(--outline-variant) 62%,transparent);}}
*{{box-sizing:border-box;}}
body{{margin:0;min-height:100svh;display:grid;place-items:center;padding:24px;overflow:hidden;position:relative;background:var(--canvas);color:var(--on-surface);font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI','PingFang SC','Hiragino Sans GB','Noto Sans CJK SC',sans-serif;-webkit-font-smoothing:antialiased;}}
.bg-deco{{position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:0;}}
.deco-shape{{position:absolute;opacity:var(--deco-opacity);}}
.deco-flower{{width:clamp(220px,34vw,380px);height:auto;right:-68px;bottom:-76px;fill:var(--deco-flower);transform:rotate(-14deg);}}
.deco-cloud{{width:clamp(240px,36vw,400px);height:auto;left:-88px;top:-84px;fill:var(--deco-cloud);transform:rotate(12deg);}}
.card{{position:relative;z-index:1;width:100%;max-width:440px;padding:32px 28px 28px;border-radius:28px;background:var(--surface);border:1px solid var(--card-border);box-shadow:var(--card-shadow);text-align:center;animation:card-in 360ms cubic-bezier(.05,.7,.1,1) both;}}
.eyebrow{{display:inline-flex;align-items:center;gap:7px;height:28px;padding:0 12px;border-radius:999px;background:var(--surface-low);color:var(--on-surface-variant);font-size:12px;font-weight:600;letter-spacing:.02em;}}
.eyebrow-dot{{width:7px;height:7px;border-radius:50%;background:var(--primary);}}
.badge{{position:relative;display:grid;place-items:center;width:78px;height:78px;margin:22px auto 18px;animation:badge-pop 460ms 60ms cubic-bezier(.34,1.56,.64,1) both;}}
.badge-bg{{position:absolute;inset:0;width:100%;height:100%;}}
.badge.is-ok .badge-bg{{fill:var(--primary-container);}}
.badge.is-ok{{color:var(--on-primary-container);}}
.badge.is-err .badge-bg{{fill:var(--err-container);}}
.badge.is-err{{color:var(--on-err-container);}}
.glyph{{position:relative;width:34px;height:34px;}}
h1{{margin:0 0 10px;font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-.01em;}}
.desc{{margin:0 auto;max-width:34ch;font-size:14px;line-height:1.65;color:var(--on-surface-variant);overflow-wrap:anywhere;}}
.acct-chip{{display:inline-flex;align-items:center;gap:10px;max-width:100%;margin:20px auto 0;padding:7px 14px 7px 7px;border-radius:999px;background:var(--surface-low);border:1px solid color-mix(in oklab,var(--outline-variant) 55%,transparent);text-align:left;}}
.acct-avatar{{flex:none;display:grid;place-items:center;width:30px;height:30px;border-radius:50%;background:var(--secondary-container);color:var(--on-primary-container);font-size:13px;font-weight:700;overflow:hidden;}}
.acct-avatar-img{{display:block;width:100%;height:100%;object-fit:cover;}}
.acct-copy{{display:grid;gap:1px;min-width:0;}}
.acct-name{{font-size:13px;font-weight:600;line-height:1.3;color:var(--on-surface);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}}
.acct-sub{{font-size:11.5px;line-height:1.3;color:var(--on-surface-variant);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}}
.actions{{display:grid;justify-items:center;gap:10px;margin-top:24px;}}
.hint{{margin:0;font-size:12px;color:var(--on-surface-variant);}}
.btn{{display:inline-flex;align-items:center;justify-content:center;min-height:42px;padding:0 24px;border:0;border-radius:999px;font:inherit;font-size:14px;font-weight:600;text-decoration:none;cursor:pointer;transition:filter 160ms ease,transform 160ms ease,opacity 160ms ease;}}
.btn.is-primary{{background:var(--primary);color:var(--on-primary);}}
.btn.is-tonal{{background:var(--primary-container);color:var(--on-primary-container);}}
.btn:hover:not(:disabled){{filter:brightness(.96);}}
.btn:active:not(:disabled){{transform:scale(.97);}}
.btn:disabled{{opacity:.58;cursor:default;}}
.btn:focus-visible{{outline:2px solid var(--primary);outline-offset:3px;}}
@keyframes card-in{{from{{opacity:0;transform:translateY(10px) scale(.98);}}to{{opacity:1;transform:translateY(0) scale(1);}}}}
@keyframes badge-pop{{from{{opacity:0;transform:scale(.76) rotate(-10deg);}}to{{opacity:1;transform:scale(1) rotate(0);}}}}
@media (max-width:480px){{body{{padding:16px;}}.card{{padding:28px 20px 24px;border-radius:24px;}}}}
@media (prefers-reduced-motion:reduce){{.card,.badge{{animation:none;}}.btn{{transition:none;}}}}
</style></head><body><div class="bg-deco" aria-hidden="true"><svg class="deco-shape deco-cloud" viewBox="0 0 200 200"><path d="{flower_path}"/></svg><svg class="deco-shape deco-flower" viewBox="0 0 200 200"><path d="{flower_path}"/></svg></div><main class="card"><div class="eyebrow"><span class="eyebrow-dot" aria-hidden="true"></span><span>HOMURA × OneDrive</span></div><div class="{badge_class}"><svg class="badge-bg" viewBox="0 0 200 200" aria-hidden="true"><path d="{flower_path}"/></svg>{badge_glyph}</div><h1>{esc_title}</h1><p class="desc">{esc_message}</p>{account_chip}{actions_html}</main></body></html>"##,
        html_lang = lang.html_lang(),
        data_mode_attr = data_mode_attr,
        esc_title = esc_title,
        esc_message = esc_message,
        favicon_hex = favicon_hex,
        flower_path = flower_path,
        primary = primary,
        on_primary = on_primary,
        primary_container = primary_container,
        on_primary_container = on_primary_container,
        secondary_container = secondary_container,
        tertiary_container = tertiary_container,
        canvas_light = canvas_light,
        canvas_dark = canvas_dark,
        badge_class = badge_class,
        badge_glyph = badge_glyph,
        account_chip = account_chip,
        actions_html = actions_html,
    )
}

async fn write_http_html(stream: &mut tokio::net::TcpStream, status: &str, html: &str) {
    let body = html.as_bytes();
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.write_all(body).await;
    let _ = stream.flush().await;
}

async fn read_http_request_line(stream: &mut tokio::net::TcpStream) -> Option<String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > MAX_CALLBACK_REQUEST_BYTES {
            return None;
        }
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.windows(2).any(|w| w == b"\n\n") {
            break;
        }
    }
    let text = String::from_utf8_lossy(&buf);
    text.lines().next().map(|s| s.trim_end().to_string())
}

async fn cancel_active_oauth(state: &OneDriveState, expected_session_id: Option<u64>) {
    let mut guard = state.active_oauth.lock().await;
    if let Some(expected) = expected_session_id {
        if guard.as_ref().is_none_or(|s| s.session_id != expected) {
            return;
        }
    }
    if let Some(mut session) = guard.take() {
        if let Some(tx) = session.cancel_tx.take() {
            let _ = tx.send(());
        }
    }
}

fn save_client_id_inner(
    app: &AppHandle,
    state: &OneDriveState,
    client_id: &str,
    using_builtin: bool,
) -> Result<OneDriveAuthStatus, String> {
    let valid_id = validate_client_id(client_id)?;
    let mut client_changed = false;
    let saved = update_credentials(app, |current| {
        let mut next = current.unwrap_or_default();
        if next.client_id != valid_id {
            client_changed = true;
            next.client_id = valid_id.clone();
            next.authority = AUTHORITY_COMMON.to_string();
            next.refresh_token = None;
            next.account_id = None;
            next.account_email = None;
            next.account_name = None;
            next.drive_id = None;
            next.drive_type = None;
            next.storage_limit = None;
            next.storage_usage = None;
            next.root_folder_id = None;
            next.root_folder_drive_id = None;
            next.root_folder_name = None;
            next.has_app_folder_scope = false;
        }
        next.using_builtin = using_builtin;
        Ok(next)
    })?;
    if client_changed {
        state.clear_token();
        if let Ok(root) = app.path().app_data_dir() {
            clear_avatar_files(&root);
        }
    }
    let root = app.path().app_data_dir().ok();
    let status = match root {
        Some(ref dir) => status_for_root(dir, Some(&saved), state.is_invalid()),
        None => status_from_creds(Some(&saved), state.is_invalid()),
    };
    let _ = app.emit(ONEDRIVE_STATUS_UPDATED_EVENT, &status);
    Ok(status)
}

#[tauri::command]
pub async fn onedrive_load_status(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
) -> Result<OneDriveAuthStatus, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let creds = tauri::async_runtime::spawn_blocking({
        let root = root.clone();
        move || read_credentials(&root)
    })
    .await
    .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())??;
    Ok(status_for_root(&root, creds.as_ref(), state.is_invalid()))
}

#[tauri::command]
pub async fn onedrive_save_client_config(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
    client_id: String,
) -> Result<OneDriveAuthStatus, String> {
    save_client_id_inner(&app, &state, &client_id, false)
}

#[tauri::command]
pub async fn onedrive_activate_builtin(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
) -> Result<OneDriveAuthStatus, String> {
    let id = builtin_client_id().ok_or_else(|| "ONEDRIVE_NO_BUILTIN".to_string())?;
    save_client_id_inner(&app, &state, &id, true)
}

#[tauri::command]
pub async fn onedrive_start_oauth(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
    theme: Option<CallbackTheme>,
    locale: Option<String>,
    request_app_folder: Option<bool>,
) -> Result<OneDriveOAuthStart, String> {
    let upgrade_app_folder = request_app_folder.unwrap_or(false);
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let creds = tauri::async_runtime::spawn_blocking(move || read_credentials(&root))
        .await
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())??
        .ok_or_else(|| "ONEDRIVE_INVALID_CLIENT: 请先配置 OneDrive Client ID".to_string())?;
    if creds.client_id.trim().is_empty() {
        return Err("ONEDRIVE_INVALID_CLIENT: 请先配置 OneDrive Client ID".into());
    }
    if upgrade_app_folder && is_business_drive_type(creds.drive_type.as_deref()) {
        return Err(BUSINESS_APPDATA_UNSUPPORTED_ERR.into());
    }

    cancel_active_oauth(&state, None).await;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "ONEDRIVE_OAUTH_BIND_FAILED: 无法启动本地回调监听".to_string())?;
    let port = listener
        .local_addr()
        .map_err(|_| "ONEDRIVE_OAUTH_BIND_FAILED".to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let verifier = generate_random_urlsafe(32)
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED: 随机数生成失败".to_string())?;
    let challenge = pkce_challenge(&verifier);
    let oauth_state = generate_random_urlsafe(24)
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED: 随机数生成失败".to_string())?;

    let (authority, auth_endpoint, token_endpoint, scope) = if upgrade_app_folder {
        (
            AUTHORITY_CONSUMERS,
            CONSUMERS_AUTH_URL,
            CONSUMERS_TOKEN_URL,
            APPFOLDER_SCOPE,
        )
    } else {
        (
            AUTHORITY_COMMON,
            COMMON_AUTH_URL,
            COMMON_TOKEN_URL,
            INITIAL_SCOPE,
        )
    };

    let mut params = vec![
        ("client_id", creds.client_id.as_str()),
        ("redirect_uri", redirect_uri.as_str()),
        ("response_type", "code"),
        ("response_mode", "query"),
        ("scope", scope),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
        ("state", oauth_state.as_str()),
    ];
    let login_hint = upgrade_app_folder
        .then(|| creds.account_email.as_deref())
        .flatten()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(hint) = login_hint {
        params.push(("login_hint", hint));
    } else {
        params.push(("prompt", "select_account"));
    }

    let auth_url = Url::parse_with_params(auth_endpoint, &params)
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())?
        .to_string();

    let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    let (result_tx, result_rx) = oneshot::channel::<Result<OneDriveAuthStatus, String>>();
    let client_id = creds.client_id.clone();
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;

    {
        let mut guard = state.active_oauth.lock().await;
        *guard = Some(ActiveOAuthSession {
            session_id,
            cancel_tx: Some(cancel_tx),
            result_rx: Some(result_rx),
        });
    }

    let app_handle = app.clone();
    let callback_theme = theme;
    let locale_override = locale.filter(|s| !s.trim().is_empty());
    let is_android = cfg!(target_os = "android");
    tauri::async_runtime::spawn(async move {
        let deadline = Instant::now() + Duration::from_secs(OAUTH_TIMEOUT_SECS);
        let lang = CallbackLang::from_opt(
            locale_override
                .as_deref()
                .or_else(|| callback_theme.as_ref().and_then(|t| t.locale.as_deref())),
        );

        let (callback_code, mut pending_stream) = loop {
            if cancel_rx.try_recv().is_ok() {
                let _ = result_tx.send(Err("ONEDRIVE_OAUTH_CANCELLED".into()));
                return;
            }
            if Instant::now() >= deadline {
                let _ = result_tx.send(Err("ONEDRIVE_OAUTH_TIMEOUT".into()));
                return;
            }
            let Ok(accepted) =
                tokio::time::timeout(Duration::from_millis(150), listener.accept()).await
            else {
                continue;
            };
            let Ok((mut stream, _)) = accepted else {
                continue;
            };
            let Some(line) = read_http_request_line(&mut stream).await else {
                continue;
            };
            let params = match parse_callback_query(&line) {
                Ok(params) => params,
                Err(err) if err == "ONEDRIVE_OAUTH_NOT_CALLBACK" => {
                    let _ = stream
                        .write_all(
                            b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        )
                        .await;
                    continue;
                }
                Err(_) => {
                    let (title, msg) = callback_error_copy(lang, "ONEDRIVE_OAUTH_INVALID_CALLBACK");
                    write_http_html(
                        &mut stream,
                        "400 Bad Request",
                        &callback_html(
                            false,
                            title,
                            msg,
                            None,
                            callback_theme.as_ref(),
                            locale_override.as_deref(),
                            is_android,
                        ),
                    )
                    .await;
                    continue;
                }
            };
            if params.get("state").map(String::as_str) != Some(oauth_state.as_str()) {
                let (title, msg) = callback_error_copy(lang, "ONEDRIVE_OAUTH_INVALID_STATE");
                write_http_html(
                    &mut stream,
                    "400 Bad Request",
                    &callback_html(
                        false,
                        title,
                        msg,
                        None,
                        callback_theme.as_ref(),
                        locale_override.as_deref(),
                        is_android,
                    ),
                )
                .await;
                continue;
            }
            if let Some(err) = params.get("error") {
                let code = if err == "access_denied" {
                    "ONEDRIVE_OAUTH_CANCELLED"
                } else {
                    "ONEDRIVE_OAUTH_DENIED"
                };
                let (title, msg) = callback_error_copy(lang, code);
                write_http_html(
                    &mut stream,
                    "200 OK",
                    &callback_html(
                        false,
                        title,
                        msg,
                        None,
                        callback_theme.as_ref(),
                        locale_override.as_deref(),
                        is_android,
                    ),
                )
                .await;
                let _ = result_tx.send(Err(code.into()));
                return;
            }
            let Some(code) = params.get("code").filter(|s| !s.is_empty()).cloned() else {
                let (title, msg) = callback_error_copy(lang, "ONEDRIVE_OAUTH_INVALID_CALLBACK");
                write_http_html(
                    &mut stream,
                    "400 Bad Request",
                    &callback_html(
                        false,
                        title,
                        msg,
                        None,
                        callback_theme.as_ref(),
                        locale_override.as_deref(),
                        is_android,
                    ),
                )
                .await;
                let _ = result_tx.send(Err("ONEDRIVE_OAUTH_INVALID_CALLBACK".into()));
                return;
            };
            break (code, stream);
        };

        let result: Result<OneDriveAuthStatus, String> = async {
            let client = build_graph_client(proxy.as_ref(), 30)?;
            let token_params = [
                ("grant_type", "authorization_code"),
                ("code", callback_code.as_str()),
                ("redirect_uri", redirect_uri.as_str()),
                ("client_id", client_id.as_str()),
                ("code_verifier", verifier.as_str()),
            ];
            let token_resp = exchange_token(&client, token_endpoint, &token_params, false).await?;
            let access_token = token_resp
                .access_token
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
            let expires_in = token_resp.expires_in.unwrap_or(3600);
            let granted_app_folder = token_resp
                .scope
                .as_deref()
                .map(scope_contains_app_folder)
                .unwrap_or(upgrade_app_folder);
            let profile = fetch_account_profile(&client, &access_token).await?;
            let avatar =
                refresh_cached_avatar(&app_handle, &client, &profile.account_id, &access_token)
                    .await;

            let mut account_changed = false;
            let saved = update_credentials(&app_handle, |current| {
                let mut next = current.unwrap_or_default();
                account_changed = next
                    .account_id
                    .as_deref()
                    .is_some_and(|old| old != profile.account_id);
                next.client_id = client_id.clone();
                next.authority = authority.to_string();
                if let Some(refresh) = token_resp.refresh_token.filter(|s| !s.is_empty()) {
                    next.refresh_token = Some(refresh);
                } else if next.refresh_token.as_deref().is_none_or(|s| s.is_empty()) {
                    return Err("ONEDRIVE_NO_REFRESH_TOKEN".into());
                }
                next.account_id = Some(profile.account_id.clone());
                next.account_email = profile.account_email.clone();
                next.account_name = profile.account_name.clone();
                next.drive_id = Some(profile.drive_id.clone());
                next.drive_type = profile.drive_type.clone();
                next.storage_limit = profile.storage_limit;
                next.storage_usage = profile.storage_usage;
                next.has_app_folder_scope =
                    !is_business_drive_type(profile.drive_type.as_deref()) && granted_app_folder;
                if account_changed {
                    next.root_folder_id = None;
                    next.root_folder_drive_id = None;
                    next.root_folder_name = None;
                }
                Ok(next)
            })?;
            let app_state = app_handle.state::<OneDriveState>();
            if account_changed {
                app_state.clear_download_urls();
            }
            app_state.set_token(access_token, expires_in);
            Ok(status_from_creds_with_avatar(Some(&saved), false, avatar))
        }
        .await;

        match &result {
            Ok(status) => {
                let _ = app_handle.emit(ONEDRIVE_STATUS_UPDATED_EVENT, status);
                let (title, msg) = match lang {
                    CallbackLang::Zh => (
                        "已连接 OneDrive",
                        "授权已完成，你的云端书库现在可以在 HOMURA 中浏览与按需阅读。",
                    ),
                    CallbackLang::En => (
                        "OneDrive connected",
                        "Authorization is complete. Your cloud library is ready to browse and read in HOMURA.",
                    ),
                    CallbackLang::Ja => (
                        "OneDrive に接続しました",
                        "認証が完了しました。クラウドの本棚を HOMURA で閲覧して読めます。",
                    ),
                };
                let html = callback_html(
                    true,
                    title,
                    msg,
                    Some(CallbackAccount {
                        name: status.account_name.as_deref(),
                        email: status.account_email.as_deref(),
                        avatar_data_url: status.account_avatar.as_deref(),
                    }),
                    callback_theme.as_ref(),
                    locale_override.as_deref(),
                    is_android,
                );
                write_http_html(&mut pending_stream, "200 OK", &html).await;
                #[cfg(desktop)]
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            Err(code) => {
                let (title, msg) = callback_error_copy(lang, code);
                let html = callback_html(
                    false,
                    title,
                    msg,
                    None,
                    callback_theme.as_ref(),
                    locale_override.as_deref(),
                    is_android,
                );
                write_http_html(&mut pending_stream, "200 OK", &html).await;
            }
        }

        let _ = result_tx.send(result);
    });

    Ok(OneDriveOAuthStart {
        session_id,
        auth_url,
    })
}

#[tauri::command]
pub async fn onedrive_wait_oauth(
    state: tauri::State<'_, OneDriveState>,
    session_id: u64,
) -> Result<OneDriveAuthStatus, String> {
    let rx = {
        let mut guard = state.active_oauth.lock().await;
        let Some(session) = guard.as_mut() else {
            return Err("ONEDRIVE_OAUTH_CANCELLED".into());
        };
        if session.session_id != session_id {
            return Err("ONEDRIVE_OAUTH_CANCELLED".into());
        }
        session
            .result_rx
            .take()
            .ok_or_else(|| "ONEDRIVE_OAUTH_CANCELLED".to_string())?
    };
    let result = rx
        .await
        .unwrap_or_else(|_| Err("ONEDRIVE_OAUTH_CANCELLED".into()));
    let mut guard = state.active_oauth.lock().await;
    if guard.as_ref().is_some_and(|s| s.session_id == session_id) {
        *guard = None;
    }
    result
}

#[tauri::command]
pub async fn onedrive_cancel_oauth(
    state: tauri::State<'_, OneDriveState>,
    session_id: Option<u64>,
) -> Result<(), String> {
    cancel_active_oauth(&state, session_id).await;
    Ok(())
}

#[tauri::command]
pub async fn onedrive_set_root_folder(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
    folder_id: Option<String>,
    folder_name: Option<String>,
    drive_id: Option<String>,
) -> Result<OneDriveAuthStatus, String> {
    let normalized_id = match folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "root")
    {
        None => None,
        Some(id) => {
            if !crate::onedrive_books::valid_folder_id(id) {
                return Err("ONEDRIVE_INVALID_FOLDER".into());
            }
            Some(id.to_string())
        }
    };
    let normalized_drive_id = match (normalized_id.as_ref(), drive_id.as_deref().map(str::trim)) {
        (Some(_), Some(did)) if !did.is_empty() => {
            if !crate::onedrive_books::valid_drive_id(did) {
                return Err("ONEDRIVE_INVALID_FOLDER".into());
            }
            Some(did.to_string())
        }
        _ => None,
    };
    let normalized_name = normalized_id.as_ref().and_then(|_| {
        folder_name
            .map(|n| {
                n.chars()
                    .filter(|c| !c.is_control())
                    .take(120)
                    .collect::<String>()
                    .trim()
                    .to_string()
            })
            .filter(|s| !s.is_empty())
    });
    let saved = update_credentials(&app, |current| {
        let mut next = current.ok_or_else(|| "ONEDRIVE_NOT_AUTHORIZED".to_string())?;
        next.root_folder_id = normalized_id.clone();
        next.root_folder_drive_id = normalized_drive_id.clone();
        next.root_folder_name = normalized_name.clone();
        Ok(next)
    })?;
    let root = app.path().app_data_dir().ok();
    let status = match root {
        Some(ref dir) => status_for_root(dir, Some(&saved), state.is_invalid()),
        None => status_from_creds(Some(&saved), state.is_invalid()),
    };
    let _ = app.emit(ONEDRIVE_STATUS_UPDATED_EVENT, &status);
    Ok(status)
}

#[tauri::command]
pub async fn onedrive_disconnect(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
) -> Result<OneDriveAuthStatus, String> {
    cancel_active_oauth(&state, None).await;
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    state.clear_token();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CREDENTIALS_WRITE.lock().unwrap_or_else(|e| e.into_inner());
        clear_credentials_files(&root)
    })
    .await
    .map_err(|_| "清理 OneDrive 凭据失败".to_string())??;
    let status = status_from_creds(None, false);
    let _ = app.emit(ONEDRIVE_STATUS_UPDATED_EVENT, &status);
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_and_callback_parsing_work() {
        let verifier = generate_random_urlsafe(32).unwrap();
        assert!(verifier.len() >= 40);
        let challenge = pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");

        let params = parse_callback_query("GET /callback?code=ms_code&state=ms_state HTTP/1.1")
            .unwrap();
        assert_eq!(params.get("code").map(String::as_str), Some("ms_code"));
        assert_eq!(params.get("state").map(String::as_str), Some("ms_state"));
        assert_eq!(
            parse_callback_query("GET /favicon.ico HTTP/1.1").unwrap_err(),
            "ONEDRIVE_OAUTH_NOT_CALLBACK"
        );
    }

    #[test]
    fn validates_client_id_and_builtin_parsing() {
        assert_eq!(
            validate_client_id("  12345678-1234-1234-1234-123456789abc  ").unwrap(),
            "12345678-1234-1234-1234-123456789abc"
        );
        assert!(validate_client_id("").is_err());
        assert!(validate_client_id("bad client id").is_err());
        assert!(validate_client_id("bad/id").is_err());
        assert!(validate_client_id("bad?id=1").is_err());

        assert_eq!(
            parse_builtin_client_id("12345678-1234-1234-1234-123456789abc").as_deref(),
            Some("12345678-1234-1234-1234-123456789abc")
        );
        assert_eq!(
            parse_builtin_client_id(r#"{"clientId":"abcdef01-2345-6789-abcd-ef0123456789"}"#)
                .as_deref(),
            Some("abcdef01-2345-6789-abcd-ef0123456789")
        );
        assert_eq!(
            parse_builtin_client_id(r#"{"client_id":"abcdef01-2345-6789-abcd-ef0123456789"}"#)
                .as_deref(),
            Some("abcdef01-2345-6789-abcd-ef0123456789")
        );
        assert_eq!(parse_builtin_client_id("   "), None);
        assert_eq!(parse_builtin_client_id(r#"{"other":"x"}"#), None);
    }

    #[test]
    fn scope_detection_and_token_invalidation_errors() {
        assert!(scope_contains_app_folder(
            "Files.Read Files.ReadWrite.AppFolder User.Read"
        ));
        assert!(scope_contains_app_folder(
            "https://graph.microsoft.com/files.readwrite.appfolder User.Read"
        ));
        assert!(!scope_contains_app_folder("Files.Read User.Read offline_access"));

        let err = classify_token_error(400, Some("invalid_grant"), true);
        assert!(err.starts_with(TOKEN_INVALID_PREFIX));
        let err_401 = classify_token_error(401, None, true);
        assert!(err_401.starts_with(TOKEN_INVALID_PREFIX));
        let err_400 = classify_token_error(400, Some("interaction_required"), true);
        assert!(err_400.starts_with(TOKEN_INVALID_PREFIX));
        let err_temp = classify_token_error(400, Some("temporarily_unavailable"), true);
        assert_eq!(err_temp, "ONEDRIVE_RATE_LIMIT");
        let err_auth_code = classify_token_error(400, Some("invalid_grant"), false);
        assert!(err_auth_code.starts_with("ONEDRIVE_AUTH_EXPIRED"));
        let err_bad_client = classify_token_error(400, Some("invalid_client"), false);
        assert!(err_bad_client.starts_with("ONEDRIVE_INVALID_CLIENT"));
    }

    #[test]
    fn credentials_roundtrip_and_status_redaction() {
        let dir = std::env::temp_dir().join(format!(
            "homura-onedrive-test-{}",
            generate_random_urlsafe(8).unwrap()
        ));
        let creds = StoredOneDriveCredentials {
            client_id: "12345678-1234-1234-1234-123456789abc".into(),
            using_builtin: true,
            authority: AUTHORITY_CONSUMERS.into(),
            refresh_token: Some("super-secret-refresh-token".into()),
            account_id: Some("ms-user-01".into()),
            account_email: Some("reader@outlook.com".into()),
            account_name: Some("Reader".into()),
            drive_id: Some("DRIVE123".into()),
            drive_type: Some("personal".into()),
            storage_limit: Some(1_000_000),
            storage_usage: Some(250_000),
            root_folder_id: Some("01BYE5RZ6QN3ZWBTUFOFD3GSPGOHDJD36K".into()),
            root_folder_drive_id: Some("b!abc_def-123".into()),
            root_folder_name: Some("Books".into()),
            has_app_folder_scope: true,
        };
        write_credentials_atomic(&dir, &creds).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join(CREDENTIALS_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let loaded = read_credentials(&dir).unwrap().unwrap();
        assert_eq!(loaded.client_id, creds.client_id);
        assert_eq!(loaded.refresh_token, creds.refresh_token);
        assert_eq!(loaded.drive_type.as_deref(), Some("personal"));
        assert!(loaded.has_app_folder_scope);

        let status = status_from_creds(Some(&loaded), false);
        assert!(status.configured);
        assert!(status.authorized);
        assert!(status.using_builtin);
        assert!(status.has_app_folder_scope);
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(!serialized.contains("super-secret-refresh-token"));
        assert!(!serialized.contains("12345678-1234-1234-1234-123456789abc"));
        let val = serde_json::to_value(&status).unwrap();
        assert!(val["clientIdHint"].as_str().unwrap().contains('…'));
        assert_eq!(val["driveId"], serde_json::json!("DRIVE123"));
        assert_eq!(val["driveType"], serde_json::json!("personal"));
        assert_eq!(val["rootFolderDriveId"], serde_json::json!("b!abc_def-123"));

        clear_credentials_files(&dir).unwrap();
        assert!(read_credentials(&dir).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn avatar_mime_and_data_url_reject_svg() {
        assert_eq!(validate_avatar_response_mime("image/jpeg"), Some("image/jpeg"));
        assert_eq!(
            validate_avatar_response_mime("image/png; charset=utf-8"),
            Some("image/png")
        );
        assert_eq!(validate_avatar_response_mime("image/webp"), Some("image/webp"));
        assert_eq!(validate_avatar_response_mime("image/gif"), Some("image/gif"));
        assert_eq!(validate_avatar_response_mime("image/svg+xml"), None);
        assert_eq!(validate_avatar_response_mime("text/html"), None);

        assert!(sanitize_avatar_data_url("data:image/png;base64,iVBORw0KGgo=").is_some());
        assert!(sanitize_avatar_data_url("data:image/svg+xml;base64,PHN2Zz4=").is_none());
        assert!(sanitize_avatar_data_url("https://graph.microsoft.com/photo").is_none());
        assert!(sanitize_avatar_data_url("data:image/png;base64,bad\"quote").is_none());
    }

    #[test]
    fn avatar_cache_roundtrip_and_cleanup() {
        let dir = std::env::temp_dir().join(format!(
            "homura-onedrive-avatar-test-{}",
            generate_random_urlsafe(8).unwrap()
        ));
        let record = StoredOneDriveAvatar {
            account_id: "ms-user-01".into(),
            data_url: "data:image/png;base64,iVBORw0KGgo=".into(),
        };
        write_cached_avatar_atomic(&dir, &record).unwrap();
        assert_eq!(
            read_cached_avatar(&dir, "ms-user-01").as_deref(),
            Some("data:image/png;base64,iVBORw0KGgo=")
        );
        assert_eq!(read_cached_avatar(&dir, "ms-other"), None);
        clear_credentials_files(&dir).unwrap();
        assert_eq!(read_cached_avatar(&dir, "ms-user-01"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn callback_html_escapes_and_splits_platforms() {
        let theme = CallbackTheme {
            locale: Some("en".into()),
            mode: Some("pure-black".into()),
            primary: Some("#0078D4".into()),
            primary_container: Some("red;evil".into()),
            ..Default::default()
        };
        let desktop_ok = callback_html(
            true,
            "OneDrive connected",
            "Ready to read.",
            Some(CallbackAccount {
                name: Some("<Alice>".into()),
                email: Some("alice@outlook.com".into()),
                avatar_data_url: Some("data:image/png;base64,iVBORw0KGgo=".into()),
            }),
            Some(&theme),
            None,
            false,
        );
        assert!(desktop_ok.contains("HOMURA × OneDrive"));
        assert!(desktop_ok.contains("lang=\"en\""));
        assert!(desktop_ok.contains("data-mode=\"dark\" data-black=\"pure\""));
        assert!(desktop_ok.contains("--primary:#0078D4;"));
        assert!(desktop_ok.contains("--primary-container:#E3DCFF;"));
        assert!(desktop_ok.contains("&lt;Alice&gt;"));
        assert!(!desktop_ok.contains("<Alice>"));
        assert!(desktop_ok.contains("Close tab"));
        assert!(!desktop_ok.contains("com.homura.reader://"));

        let android_ok = callback_html(
            true,
            "已连接 OneDrive",
            "已完成授权。",
            Some(CallbackAccount {
                name: Some("Reader".into()),
                email: Some("reader@outlook.com".into()),
                avatar_data_url: Some("data:image/svg+xml;base64,PHN2Zz4=".into()),
            }),
            None,
            Some("zh-CN"),
            true,
        );
        assert!(android_ok.contains("com.homura.reader://oauth-done"));
        assert!(!android_ok.contains("PHN2Zz4="));
    }

    #[test]
    fn state_token_and_download_url_cache_lifecycle() {
        let state = OneDriveState::default();
        assert!(!state.is_invalid());
        state.set_token("tok_1".into(), 3600);
        assert_eq!(state.get_cached_token().as_deref(), Some("tok_1"));
        state.put_download_url(
            "drive1",
            "item1",
            CachedDownloadUrl {
                url: "https://eastus.storage.live.com/file".into(),
                total_size: Some(123),
                version_key: Some("etag1".into()),
                fetched_at: Instant::now(),
            },
        );
        assert!(state
            .get_download_url("drive1", "item1", Duration::from_secs(60))
            .is_some());
        state.mark_invalid();
        assert!(state.is_invalid());
        assert_eq!(state.get_cached_token(), None);
        state.clear_token();
        assert!(!state.is_invalid());
        assert!(state
            .get_download_url("drive1", "item1", Duration::from_secs(60))
            .is_none());
    }
}
