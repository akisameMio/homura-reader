/* ============================================================================
HOMURA · Google Drive OAuth 2.0（BYO Desktop Client + PKCE）
----------------------------------------------------------------------------
使用用户自备的 Google Cloud「桌面应用」OAuth 凭据与 drive.readonly 只读权限；
桌面与 Android 统一通过临时 127.0.0.1 回环端口承接授权码，Refresh Token 仅
存入应用私有凭据文件（0o600 原子写），Access Token 仅驻留内存。
========================================================================== */

use base64::{engine::general_purpose::STANDARD, engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{header, Client, Url};
use ring::rand::SystemRandom;
use ring::signature::{RsaKeyPair, RSA_PKCS1_SHA256};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex as AsyncMutex};
#[cfg(target_os = "android")]
use webpki_root_certs::TLS_SERVER_ROOT_CERTS;

const CREDENTIALS_FILE: &str = "homura-gdrive-credentials.json";
const CREDENTIALS_TEMP_FILE: &str = ".homura-gdrive-credentials.json.tmp";
const MAX_CREDENTIAL_BYTES: usize = 64 * 1024;
const MAX_CLIENT_JSON_BYTES: usize = 32 * 1024;
const MAX_CALLBACK_REQUEST_BYTES: usize = 16 * 1024;
const OAUTH_TIMEOUT_SECS: u64 = 180;
const ACCESS_TOKEN_SAFETY_MARGIN: Duration = Duration::from_secs(60);

const DRIVE_READONLY_SCOPE: &str = "https://www.googleapis.com/auth/drive.readonly";
const JWT_BEARER_GRANT: &str = "urn:ietf:params:oauth:grant-type:jwt-bearer";
pub(crate) const AUTH_MODE_OAUTH: &str = "oauth";
pub(crate) const AUTH_MODE_SERVICE_ACCOUNT: &str = "service_account";
const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
pub(crate) const GOOGLE_DRIVE_ABOUT_URL: &str =
    "https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress,displayName)";
const ANDROID_RETURN_SCHEME: &str = "com.homura.reader://oauth-done";
const BUILTIN_GDRIVE_JSON: &str = include_str!(concat!(env!("OUT_DIR"), "/homura-gdrive-builtin.json"));

static CREDENTIALS_WRITE: Mutex<()> = Mutex::new(());
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredGDriveCredentials {
    #[serde(default)]
    pub(crate) auth_mode: String,
    #[serde(default)]
    pub(crate) client_id: String,
    #[serde(default)]
    pub(crate) client_secret: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) service_account_email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) service_account_private_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) account_sub: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) account_email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) account_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) root_folder_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) root_folder_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveAuthStatus {
    pub auth_mode: String,
    pub configured: bool,
    pub authorized: bool,
    pub has_client_secret: bool,
    pub client_id_hint: String,
    pub account_sub: Option<String>,
    pub account_email: Option<String>,
    pub account_name: Option<String>,
    pub root_folder_id: Option<String>,
    pub root_folder_name: Option<String>,
    pub token_invalid: bool,
    pub has_builtin: bool,
    pub builtin_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveOAuthStart {
    pub auth_url: String,
    pub session_id: u64,
}

struct ActiveOAuthSession {
    session_id: u64,
    cancel_tx: Option<oneshot::Sender<()>>,
    result_rx: Option<oneshot::Receiver<Result<GDriveAuthStatus, String>>>,
}

#[derive(Default)]
struct CachedToken {
    token: Option<(String, Instant)>,
    invalid: bool,
}

#[derive(Default)]
pub struct GDriveState {
    cached: Mutex<CachedToken>,
    refresh_lock: AsyncMutex<()>,
    active_oauth: AsyncMutex<Option<ActiveOAuthSession>>,
}

impl GDriveState {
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

pub(crate) fn effective_auth_mode(creds: &StoredGDriveCredentials) -> &'static str {
    if creds.auth_mode == AUTH_MODE_SERVICE_ACCOUNT {
        AUTH_MODE_SERVICE_ACCOUNT
    } else {
        AUTH_MODE_OAUTH
    }
}

pub(crate) fn builtin_mode() -> Option<&'static str> {
    let trimmed = BUILTIN_GDRIVE_JSON.trim();
    if trimmed.is_empty() {
        return None;
    }
    match parse_imported_json(trimmed).ok()? {
        ImportedGoogleJson::ServiceAccount { .. } => Some(AUTH_MODE_SERVICE_ACCOUNT),
        ImportedGoogleJson::OAuthDesktop { .. } => Some(AUTH_MODE_OAUTH),
    }
}

pub(crate) fn status_from_creds(
    creds: Option<&StoredGDriveCredentials>,
    token_invalid: bool,
) -> GDriveAuthStatus {
    let b_mode = builtin_mode();
    let has_builtin = b_mode.is_some();
    let builtin_mode_owned = b_mode.map(str::to_string);
    let Some(creds) = creds else {
        return GDriveAuthStatus {
            auth_mode: AUTH_MODE_OAUTH.to_string(),
            configured: false,
            authorized: false,
            has_client_secret: false,
            client_id_hint: String::new(),
            account_sub: None,
            account_email: None,
            account_name: None,
            root_folder_id: None,
            root_folder_name: None,
            token_invalid: false,
            has_builtin,
            builtin_mode: builtin_mode_owned,
        };
    };
    if effective_auth_mode(creds) == AUTH_MODE_SERVICE_ACCOUNT {
        let email = creds
            .service_account_email
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let has_key = creds
            .service_account_private_key
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        let ready = email.is_some() && has_key;
        return GDriveAuthStatus {
            auth_mode: AUTH_MODE_SERVICE_ACCOUNT.to_string(),
            configured: ready,
            authorized: ready,
            has_client_secret: false,
            client_id_hint: String::new(),
            account_sub: email.map(str::to_string).or_else(|| creds.account_sub.clone()),
            account_email: email.map(str::to_string).or_else(|| creds.account_email.clone()),
            account_name: creds.account_name.clone(),
            root_folder_id: creds.root_folder_id.clone(),
            root_folder_name: creds.root_folder_name.clone(),
            token_invalid: ready && token_invalid,
            has_builtin,
            builtin_mode: builtin_mode_owned,
        };
    }
    let configured = !creds.client_id.trim().is_empty();
    let authorized = configured && creds.refresh_token.as_deref().is_some_and(|t| !t.is_empty());
    GDriveAuthStatus {
        auth_mode: AUTH_MODE_OAUTH.to_string(),
        configured,
        authorized,
        has_client_secret: !creds.client_secret.trim().is_empty(),
        client_id_hint: client_id_hint(&creds.client_id),
        account_sub: creds.account_sub.clone(),
        account_email: creds.account_email.clone(),
        account_name: creds.account_name.clone(),
        root_folder_id: creds.root_folder_id.clone(),
        root_folder_name: creds.root_folder_name.clone(),
        token_invalid: authorized && token_invalid,
        has_builtin,
        builtin_mode: builtin_mode_owned,
    }
}

fn validate_client_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if id.is_empty()
        || id.len() > 512
        || id.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("GDRIVE_INVALID_CLIENT: Client ID 格式无效".into());
    }
    Ok(id.to_string())
}

fn validate_client_secret(raw: &str) -> Result<String, String> {
    let secret = raw.trim();
    if secret.len() > 512 || secret.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("GDRIVE_INVALID_CLIENT: Client Secret 格式无效".into());
    }
    Ok(secret.to_string())
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ImportedGoogleJson {
    ServiceAccount {
        client_email: String,
        private_key: String,
        project_id: Option<String>,
    },
    OAuthDesktop {
        client_id: String,
        client_secret: String,
    },
}

fn validate_service_account_email(raw: &str) -> Result<String, String> {
    let email = raw.trim();
    if email.is_empty()
        || email.len() > 512
        || !email.contains('@')
        || email.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("GDRIVE_INVALID_SERVICE_ACCOUNT: 服务账号邮箱无效".into());
    }
    Ok(email.to_string())
}

fn decode_pkcs8_pem(pem: &str) -> Result<Vec<u8>, String> {
    const BEGIN: &str = "-----BEGIN PRIVATE KEY-----";
    const END: &str = "-----END PRIVATE KEY-----";
    let trimmed = pem.trim();
    let start = trimmed
        .find(BEGIN)
        .ok_or("GDRIVE_INVALID_SERVICE_ACCOUNT: 私钥缺少 PKCS#8 PEM 头")?;
    let body_start = start + BEGIN.len();
    let end = trimmed[body_start..]
        .find(END)
        .ok_or("GDRIVE_INVALID_SERVICE_ACCOUNT: 私钥缺少 PKCS#8 PEM 尾")?;
    let b64: String = trimmed[body_start..body_start + end]
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if b64.is_empty() {
        return Err("GDRIVE_INVALID_SERVICE_ACCOUNT: 私钥内容为空".into());
    }
    let der = STANDARD
        .decode(b64)
        .map_err(|_| "GDRIVE_INVALID_SERVICE_ACCOUNT: 私钥 Base64 无效")?;
    RsaKeyPair::from_pkcs8(&der)
        .map_err(|_| "GDRIVE_INVALID_SERVICE_ACCOUNT: 私钥不是有效的 RSA PKCS#8 密钥")?;
    Ok(der)
}

pub(crate) fn sign_service_account_jwt(
    client_email: &str,
    private_key_pem: &str,
) -> Result<String, String> {
    let der = decode_pkcs8_pem(private_key_pem)?;
    let key_pair = RsaKeyPair::from_pkcs8(&der)
        .map_err(|_| "GDRIVE_INVALID_SERVICE_ACCOUNT: 私钥解析失败")?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "GDRIVE_REQUEST_FAILED: 系统时间异常")?
        .as_secs();
    let header_b64 = URL_SAFE_NO_PAD.encode(r#"{"alg":"RS256","typ":"JWT"}"#);
    let claims = serde_json::json!({
        "iss": client_email,
        "scope": DRIVE_READONLY_SCOPE,
        "aud": GOOGLE_TOKEN_URL,
        "iat": now,
        "exp": now + 3600
    });
    let claims_bytes = serde_json::to_vec(&claims)
        .map_err(|_| "GDRIVE_REQUEST_FAILED: JWT 序列化失败")?;
    let claims_b64 = URL_SAFE_NO_PAD.encode(claims_bytes);
    let signing_input = format!("{header_b64}.{claims_b64}");
    let mut signature = vec![0u8; key_pair.public().modulus_len()];
    let rng = SystemRandom::new();
    key_pair
        .sign(
            &RSA_PKCS1_SHA256,
            &rng,
            signing_input.as_bytes(),
            &mut signature,
        )
        .map_err(|_| "GDRIVE_INVALID_SERVICE_ACCOUNT: JWT 签名失败")?;
    let sig_b64 = URL_SAFE_NO_PAD.encode(&signature);
    Ok(format!("{signing_input}.{sig_b64}"))
}

pub(crate) fn parse_imported_json(raw: &str) -> Result<ImportedGoogleJson, String> {
    if raw.len() > MAX_CLIENT_JSON_BYTES {
        return Err("GDRIVE_INVALID_CLIENT: 凭据 JSON 文件过大".into());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(raw.trim()).map_err(|_| "GDRIVE_INVALID_CLIENT: JSON 格式无效")?;
    let obj = parsed
        .as_object()
        .ok_or("GDRIVE_INVALID_CLIENT: JSON 顶层须为对象")?;
    if obj.get("type").and_then(|v| v.as_str()) == Some(AUTH_MODE_SERVICE_ACCOUNT) {
        let email = obj
            .get("client_email")
            .and_then(|v| v.as_str())
            .ok_or("GDRIVE_INVALID_SERVICE_ACCOUNT: 缺少 client_email")?;
        let private_key = obj
            .get("private_key")
            .and_then(|v| v.as_str())
            .ok_or("GDRIVE_INVALID_SERVICE_ACCOUNT: 缺少 private_key")?;
        let valid_email = validate_service_account_email(email)?;
        let _ = decode_pkcs8_pem(private_key)?;
        let project_id = obj
            .get("project_id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control))
            .map(str::to_string);
        return Ok(ImportedGoogleJson::ServiceAccount {
            client_email: valid_email,
            private_key: private_key.trim().to_string(),
            project_id,
        });
    }
    if let Some(installed) = obj.get("installed").and_then(|v| v.as_object()) {
        let client_id = installed
            .get("client_id")
            .and_then(|v| v.as_str())
            .ok_or("GDRIVE_INVALID_CLIENT: 缺少 installed.client_id")?;
        let client_secret = installed
            .get("client_secret")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return Ok(ImportedGoogleJson::OAuthDesktop {
            client_id: validate_client_id(client_id)?,
            client_secret: validate_client_secret(client_secret)?,
        });
    }
    if obj.contains_key("web") {
        return Err("GDRIVE_WEB_CLIENT_UNSUPPORTED: 请在 Google Cloud 创建「桌面应用」类型的 OAuth 客户端".into());
    }
    Err("GDRIVE_INVALID_CLIENT: 未识别到服务账号或桌面应用 OAuth JSON".into())
}

fn encode_form_body(pairs: &[(&str, &str)]) -> Result<String, String> {
    let url = Url::parse_with_params("https://oauth2.googleapis.com/", pairs)
        .map_err(|_| "GDRIVE_REQUEST_FAILED: 表单编码失败".to_string())?;
    Ok(url.query().unwrap_or_default().to_string())
}

fn generate_random_urlsafe(len: usize) -> Result<String, String> {
    let mut bytes = vec![0u8; len];
    getrandom::getrandom(&mut bytes).map_err(|_| "GDRIVE_REQUEST_FAILED: 随机数生成失败")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub(crate) fn build_google_client(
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
                .map_err(|_| "GDRIVE_NETWORK: 代理配置无效".to_string())?,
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
            .map_err(|_| "GDRIVE_NETWORK: TLS 初始化失败".to_string())?,
    );
    builder
        .build()
        .map_err(|_| "GDRIVE_NETWORK: 网络初始化失败".to_string())
}

pub(crate) fn classify_reqwest_error(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        return "GDRIVE_TIMEOUT";
    }
    let mut source = std::error::Error::source(&error);
    while let Some(cause) = source {
        let io_error = cause.downcast_ref::<io::Error>();
        if io_error.is_some_and(|inner| inner.kind() == io::ErrorKind::ConnectionRefused) {
            return "GDRIVE_NETWORK";
        }
        source = io_error
            .and_then(io::Error::get_ref)
            .map(|inner| inner as &dyn std::error::Error)
            .or_else(|| cause.source());
    }
    "GDRIVE_NETWORK"
}

fn validate_credentials_record(creds: &StoredGDriveCredentials) -> Result<(), String> {
    if effective_auth_mode(creds) == AUTH_MODE_SERVICE_ACCOUNT {
        if let Some(email) = creds.service_account_email.as_deref() {
            validate_service_account_email(email)?;
        }
        if let Some(key) = creds.service_account_private_key.as_deref() {
            if key.len() > 16 * 1024 {
                return Err("GDRIVE_INVALID_SERVICE_ACCOUNT: 私钥超出上限".into());
            }
            let _ = decode_pkcs8_pem(key)?;
        }
    } else {
        if !creds.client_id.is_empty() {
            validate_client_id(&creds.client_id)?;
        }
        if !creds.client_secret.is_empty() {
            validate_client_secret(&creds.client_secret)?;
        }
        if let Some(token) = creds.refresh_token.as_deref() {
            if token.len() > 8192 || token.chars().any(|c| c.is_control()) {
                return Err("GDRIVE_INVALID_CREDENTIALS: 凭据格式无效".into());
            }
        }
    }
    if let Some(folder_id) = creds.root_folder_id.as_deref() {
        if !crate::gdrive_books::valid_drive_id(folder_id) {
            return Err("GDRIVE_INVALID_CREDENTIALS: 根目录 ID 无效".into());
        }
    }
    Ok(())
}

pub(crate) fn read_credentials(root: &Path) -> Result<Option<StoredGDriveCredentials>, String> {
    let target = root.join(CREDENTIALS_FILE);
    if !target.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&target).map_err(|_| "读取 Google Drive 凭据失败".to_string())?;
    if bytes.len() > MAX_CREDENTIAL_BYTES {
        return Err("Google Drive 凭据文件超出上限".into());
    }
    let creds: StoredGDriveCredentials =
        serde_json::from_slice(&bytes).map_err(|_| "Google Drive 凭据格式损坏".to_string())?;
    validate_credentials_record(&creds)?;
    Ok(Some(creds))
}

pub(crate) fn write_credentials_atomic(
    root: &Path,
    creds: &StoredGDriveCredentials,
) -> Result<(), String> {
    validate_credentials_record(creds)?;
    std::fs::create_dir_all(root).map_err(|_| "无法创建应用数据目录".to_string())?;
    let target = root.join(CREDENTIALS_FILE);
    let temp = root.join(CREDENTIALS_TEMP_FILE);
    let payload = serde_json::to_vec(creds).map_err(|_| "凭据序列化失败".to_string())?;
    if payload.len() > MAX_CREDENTIAL_BYTES {
        return Err("Google Drive 凭据超出上限".into());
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
            .map_err(|_| "无法写入 Google Drive 凭据临时文件".to_string())?;
        std::io::Write::write_all(&mut file, &payload)
            .map_err(|_| "写入 Google Drive 凭据失败".to_string())?;
        let _ = file.sync_all();
    }
    std::fs::rename(&temp, &target).map_err(|_| {
        let _ = std::fs::remove_file(&temp);
        "保存 Google Drive 凭据失败".to_string()
    })
}

fn clear_credentials_files(root: &Path) -> Result<(), String> {
    for name in [CREDENTIALS_FILE, CREDENTIALS_TEMP_FILE] {
        let path = root.join(name);
        if path.exists() {
            std::fs::remove_file(path).map_err(|_| "清理 Google Drive 凭据失败".to_string())?;
        }
    }
    Ok(())
}

pub(crate) fn update_credentials<F>(
    app: &AppHandle,
    updater: F,
) -> Result<StoredGDriveCredentials, String>
where
    F: FnOnce(Option<StoredGDriveCredentials>) -> Result<StoredGDriveCredentials, String>,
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

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    error: Option<String>,
}

#[derive(Deserialize)]
struct AboutResponse {
    user: Option<AboutUser>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AboutUser {
    pub(crate) permission_id: Option<String>,
    pub(crate) email_address: Option<String>,
    pub(crate) display_name: Option<String>,
}

pub(crate) async fn fetch_drive_user(
    client: &Client,
    access_token: &str,
) -> Result<AboutUser, String> {
    let response = client
        .get(GOOGLE_DRIVE_ABOUT_URL)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(classify_reqwest_error)?;
    let status = response.status().as_u16();
    if status == 401 {
        return Err("GDRIVE_UNAUTHORIZED".into());
    }
    if status == 403 {
        return Err("GDRIVE_FORBIDDEN".into());
    }
    if status == 429 || status == 503 {
        return Err("GDRIVE_RATE_LIMIT".into());
    }
    if !(200..300).contains(&status) {
        return Err(format!("GDRIVE_HTTP_{status}"));
    }
    let body = response
        .bytes()
        .await
        .map_err(classify_reqwest_error)?;
    let parsed: AboutResponse = serde_json::from_slice(&body)
        .map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())?;
    parsed
        .user
        .ok_or_else(|| "GDRIVE_INVALID_RESPONSE".to_string())
}

async fn exchange_token(
    client: &Client,
    token_url: &str,
    pairs: &[(&str, &str)],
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
    let payload: TokenResponse = serde_json::from_slice(&body_bytes)
        .unwrap_or(TokenResponse {
            access_token: None,
            refresh_token: None,
            expires_in: None,
            error: None,
        });
    if !(200..300).contains(&status) {
        if payload.error.as_deref() == Some("invalid_grant") {
            return Err("GDRIVE_AUTH_EXPIRED".into());
        }
        if payload.error.as_deref() == Some("invalid_client") {
            return Err("GDRIVE_INVALID_CLIENT".into());
        }
        if status == 429 || status == 503 {
            return Err("GDRIVE_RATE_LIMIT".into());
        }
        return Err(format!("GDRIVE_OAUTH_FAILED_{status}"));
    }
    Ok(payload)
}

pub(crate) async fn get_valid_access_token(
    app: &AppHandle,
    state: &GDriveState,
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
        .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())??
        .ok_or_else(|| "GDRIVE_NOT_AUTHORIZED".to_string())?;
    let client = build_google_client(proxy, 30)?;
    if effective_auth_mode(&creds) == AUTH_MODE_SERVICE_ACCOUNT {
        let email = creds
            .service_account_email
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "GDRIVE_NOT_AUTHORIZED".to_string())?;
        let key = creds
            .service_account_private_key
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "GDRIVE_NOT_AUTHORIZED".to_string())?;
        let assertion = sign_service_account_jwt(email, key)?;
        let params = [
            ("grant_type", JWT_BEARER_GRANT),
            ("assertion", assertion.as_str()),
        ];
        return match exchange_token(&client, GOOGLE_TOKEN_URL, &params).await {
            Ok(token_resp) => {
                let access = token_resp
                    .access_token
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "GDRIVE_INVALID_RESPONSE".to_string())?;
                let expires_in = token_resp.expires_in.unwrap_or(3600);
                state.set_token(access.clone(), expires_in);
                Ok(access)
            }
            Err(err) if err == "GDRIVE_AUTH_EXPIRED" => {
                state.mark_invalid();
                Err(err)
            }
            Err(err) => Err(err),
        };
    }
    let refresh_token = creds
        .refresh_token
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GDRIVE_NOT_AUTHORIZED".to_string())?;
    let mut params = vec![
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("client_id", creds.client_id.as_str()),
    ];
    if !creds.client_secret.is_empty() {
        params.push(("client_secret", creds.client_secret.as_str()));
    }
    match exchange_token(&client, GOOGLE_TOKEN_URL, &params).await {
        Ok(token_resp) => {
            let access = token_resp
                .access_token
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "GDRIVE_INVALID_RESPONSE".to_string())?;
            let expires_in = token_resp.expires_in.unwrap_or(3600);
            state.set_token(access.clone(), expires_in);
            if let Some(new_refresh) = token_resp.refresh_token.filter(|s| !s.is_empty()) {
                let _ = update_credentials(app, |current| {
                    let mut c = current.unwrap_or_else(|| creds.clone());
                    c.refresh_token = Some(new_refresh);
                    Ok(c)
                });
            }
            Ok(access)
        }
        Err(err) if err == "GDRIVE_AUTH_EXPIRED" => {
            state.mark_invalid();
            Err(err)
        }
        Err(err) => Err(err),
    }
}

fn parse_callback_query(request_line: &str) -> Result<HashMap<String, String>, String> {
    let target = request_line
        .split_whitespace()
        .nth(1)
        .ok_or("GDRIVE_OAUTH_INVALID_CALLBACK")?;
    let url = Url::parse(&format!("http://127.0.0.1{target}"))
        .map_err(|_| "GDRIVE_OAUTH_INVALID_CALLBACK")?;
    if url.path() != "/callback" {
        return Err("GDRIVE_OAUTH_NOT_CALLBACK".into());
    }
    Ok(url.query_pairs().into_owned().collect())
}

fn callback_html(success: bool, message: &str) -> String {
    let title = if success {
        "授权完成"
    } else {
        "授权未完成"
    };
    let color = if success { "#2f6b4f" } else { "#a63a3a" };
    let return_link = if success {
        format!(
            "<p><a href=\"{ANDROID_RETURN_SCHEME}\" style=\"display:inline-block;margin-top:12px;padding:10px 18px;border-radius:999px;background:#6750a4;color:#fff;text-decoration:none;font-weight:600;\">返回 HOMURA</a></p><script>setTimeout(function(){{try{{window.location.href='{ANDROID_RETURN_SCHEME}';}}catch(e){{}}}},120);</script>"
        )
    } else {
        String::new()
    };
    format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>HOMURA · {title}</title></head><body style=\"margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f5f4f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1d1b20;\"><main style=\"max-width:420px;margin:24px;padding:28px 24px;border-radius:20px;background:#fff;box-shadow:0 8px 32px rgba(0,0,0,.08);text-align:center;\"><h1 style=\"margin:0 0 10px;font-size:20px;color:{color};\">{title}</h1><p style=\"margin:0;font-size:14px;line-height:1.6;color:#49454f;\">{message}</p>{return_link}</main></body></html>"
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

async fn cancel_active_oauth(state: &GDriveState) {
    let mut guard = state.active_oauth.lock().await;
    if let Some(mut session) = guard.take() {
        if let Some(tx) = session.cancel_tx.take() {
            let _ = tx.send(());
        }
    }
}

#[tauri::command]
pub async fn gdrive_load_status(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
) -> Result<GDriveAuthStatus, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let creds = tauri::async_runtime::spawn_blocking(move || read_credentials(&root))
        .await
        .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())??;
    Ok(status_from_creds(creds.as_ref(), state.is_invalid()))
}

#[tauri::command]
pub async fn gdrive_save_client_config(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    client_id: String,
    client_secret: String,
) -> Result<GDriveAuthStatus, String> {
    let valid_id = validate_client_id(&client_id)?;
    let valid_secret = validate_client_secret(&client_secret)?;
    let mut client_changed = false;
    let saved = update_credentials(&app, |current| {
        let mut next = current.unwrap_or_default();
        let switched_mode = effective_auth_mode(&next) != AUTH_MODE_OAUTH;
        next.auth_mode = AUTH_MODE_OAUTH.to_string();
        next.service_account_email = None;
        next.service_account_private_key = None;
        if switched_mode || next.client_id != valid_id {
            client_changed = true;
            next.client_id = valid_id.clone();
            next.client_secret = valid_secret.clone();
            next.refresh_token = None;
            next.account_sub = None;
            next.account_email = None;
            next.account_name = None;
            next.root_folder_id = None;
            next.root_folder_name = None;
        } else if !valid_secret.is_empty() {
            next.client_secret = valid_secret.clone();
        }
        Ok(next)
    })?;
    if client_changed {
        state.clear_token();
    }
    Ok(status_from_creds(Some(&saved), state.is_invalid()))
}

#[tauri::command]
pub async fn gdrive_import_client_json(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    raw_json: String,
) -> Result<GDriveAuthStatus, String> {
    match parse_imported_json(&raw_json)? {
        ImportedGoogleJson::ServiceAccount {
            client_email,
            private_key,
            project_id,
        } => {
            let saved = update_credentials(&app, |current| {
                let mut next = current.unwrap_or_default();
                let same_account = effective_auth_mode(&next) == AUTH_MODE_SERVICE_ACCOUNT
                    && next.service_account_email.as_deref() == Some(client_email.as_str());
                next.auth_mode = AUTH_MODE_SERVICE_ACCOUNT.to_string();
                next.client_id.clear();
                next.client_secret.clear();
                next.refresh_token = None;
                next.service_account_email = Some(client_email.clone());
                next.service_account_private_key = Some(private_key.clone());
                next.account_sub = Some(client_email.clone());
                next.account_email = Some(client_email.clone());
                next.account_name = project_id.clone().or_else(|| Some(client_email.clone()));
                if !same_account {
                    next.root_folder_id = None;
                    next.root_folder_name = None;
                }
                Ok(next)
            })?;
            state.clear_token();
            Ok(status_from_creds(Some(&saved), false))
        }
        ImportedGoogleJson::OAuthDesktop {
            client_id,
            client_secret,
        } => gdrive_save_client_config(app, state, client_id, client_secret).await,
    }
}

#[tauri::command]
pub async fn gdrive_activate_builtin(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
) -> Result<GDriveAuthStatus, String> {
    if BUILTIN_GDRIVE_JSON.trim().is_empty() {
        return Err("GDRIVE_NO_BUILTIN".into());
    }
    gdrive_import_client_json(app, state, BUILTIN_GDRIVE_JSON.to_string()).await
}

#[tauri::command]
pub async fn gdrive_start_oauth(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
) -> Result<GDriveOAuthStart, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let creds = tauri::async_runtime::spawn_blocking(move || read_credentials(&root))
        .await
        .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())??
        .ok_or_else(|| "GDRIVE_INVALID_CLIENT: 请先配置 Google OAuth Client ID".to_string())?;
    if creds.client_id.trim().is_empty() {
        return Err("GDRIVE_INVALID_CLIENT: 请先配置 Google OAuth Client ID".into());
    }

    cancel_active_oauth(&state).await;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "GDRIVE_OAUTH_BIND_FAILED: 无法启动本地回调监听".to_string())?;
    let port = listener
        .local_addr()
        .map_err(|_| "GDRIVE_OAUTH_BIND_FAILED".to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let verifier = generate_random_urlsafe(32)?;
    let challenge = pkce_challenge(&verifier);
    let oauth_state = generate_random_urlsafe(24)?;

    let auth_url = Url::parse_with_params(
        GOOGLE_AUTH_URL,
        &[
            ("client_id", creds.client_id.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("response_type", "code"),
            ("scope", DRIVE_READONLY_SCOPE),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
            ("state", oauth_state.as_str()),
        ],
    )
    .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?
    .to_string();

    let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    let (result_tx, result_rx) = oneshot::channel::<Result<GDriveAuthStatus, String>>();
    let app_handle = app.clone();
    let client_id = creds.client_id.clone();
    let client_secret = creds.client_secret.clone();
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;

    {
        let mut guard = state.active_oauth.lock().await;
        *guard = Some(ActiveOAuthSession {
            session_id,
            cancel_tx: Some(cancel_tx),
            result_rx: Some(result_rx),
        });
    }

    let state_arc = app_handle;
    tauri::async_runtime::spawn(async move {
        let deadline = Instant::now() + Duration::from_secs(OAUTH_TIMEOUT_SECS);

        let callback_code = loop {
            if cancel_rx.try_recv().is_ok() {
                let _ = result_tx.send(Err("GDRIVE_OAUTH_CANCELLED".into()));
                return;
            }
            if Instant::now() >= deadline {
                let _ = result_tx.send(Err("GDRIVE_OAUTH_TIMEOUT".into()));
                return;
            }
            let Ok(accepted) = tokio::time::timeout(Duration::from_millis(150), listener.accept()).await else {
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
                Err(err) if err == "GDRIVE_OAUTH_NOT_CALLBACK" => {
                    let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                    continue;
                }
                Err(_) => {
                    write_http_html(&mut stream, "400 Bad Request", &callback_html(false, "回调请求无效，请返回应用重试。")).await;
                    continue;
                }
            };
            if params.get("state").map(String::as_str) != Some(oauth_state.as_str()) {
                write_http_html(&mut stream, "400 Bad Request", &callback_html(false, "授权校验参数不匹配，已拒绝本次回调。")).await;
                continue;
            }
            if let Some(err) = params.get("error") {
                let msg = if err == "access_denied" {
                    "你已取消 Google Drive 授权，可返回 HOMURA。"
                } else {
                    "Google 授权未完成，请返回 HOMURA 重试。"
                };
                write_http_html(&mut stream, "200 OK", &callback_html(false, msg)).await;
                let code = if err == "access_denied" { "GDRIVE_OAUTH_CANCELLED" } else { "GDRIVE_OAUTH_DENIED" };
                let _ = result_tx.send(Err(code.into()));
                return;
            }
            let Some(code) = params.get("code").filter(|s| !s.is_empty()).cloned() else {
                write_http_html(&mut stream, "400 Bad Request", &callback_html(false, "未收到授权码，请返回 HOMURA 重试。")).await;
                let _ = result_tx.send(Err("GDRIVE_OAUTH_INVALID_CALLBACK".into()));
                return;
            };
            write_http_html(&mut stream, "200 OK", &callback_html(true, "已收到授权结果，正在完成连接，现在可以返回 HOMURA。")).await;
            break code;
        };

        let result: Result<GDriveAuthStatus, String> = async {
            let client = build_google_client(proxy.as_ref(), 30)?;
            let mut params = vec![
                ("grant_type", "authorization_code"),
                ("code", callback_code.as_str()),
                ("redirect_uri", redirect_uri.as_str()),
                ("client_id", client_id.as_str()),
                ("code_verifier", verifier.as_str()),
            ];
            if !client_secret.is_empty() {
                params.push(("client_secret", client_secret.as_str()));
            }
            let token_resp = exchange_token(&client, GOOGLE_TOKEN_URL, &params).await?;
            let access_token = token_resp
                .access_token
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "GDRIVE_INVALID_RESPONSE".to_string())?;
            let expires_in = token_resp.expires_in.unwrap_or(3600);
            let user = fetch_drive_user(&client, &access_token).await?;
            let account_sub = user
                .permission_id
                .clone()
                .filter(|s| !s.is_empty())
                .or_else(|| user.email_address.clone().filter(|s| !s.is_empty()))
                .ok_or_else(|| "GDRIVE_INVALID_RESPONSE".to_string())?;

            let saved = update_credentials(&state_arc, |current| {
                let mut next = current.unwrap_or_default();
                let account_changed = next
                    .account_sub
                    .as_deref()
                    .is_some_and(|old| old != account_sub);
                next.client_id = client_id.clone();
                if !client_secret.is_empty() {
                    next.client_secret = client_secret.clone();
                }
                if let Some(refresh) = token_resp.refresh_token.filter(|s| !s.is_empty()) {
                    next.refresh_token = Some(refresh);
                } else if next.refresh_token.as_deref().is_none_or(|s| s.is_empty()) {
                    return Err("GDRIVE_NO_REFRESH_TOKEN".into());
                }
                next.account_sub = Some(account_sub.clone());
                next.account_email = user.email_address.clone();
                next.account_name = user.display_name.clone();
                if account_changed {
                    next.root_folder_id = None;
                    next.root_folder_name = None;
                }
                Ok(next)
            })?;
            let app_state = state_arc.state::<GDriveState>();
            app_state.set_token(access_token, expires_in);
            Ok(status_from_creds(Some(&saved), false))
        }
        .await;

        let _ = result_tx.send(result);
    });

    Ok(GDriveOAuthStart {
        auth_url,
        session_id,
    })
}

#[tauri::command]
pub async fn gdrive_wait_oauth(
    state: tauri::State<'_, GDriveState>,
    session_id: u64,
) -> Result<GDriveAuthStatus, String> {
    let rx = {
        let mut guard = state.active_oauth.lock().await;
        let Some(session) = guard.as_mut() else {
            return Err("GDRIVE_OAUTH_CANCELLED".into());
        };
        if session.session_id != session_id {
            return Err("GDRIVE_OAUTH_CANCELLED".into());
        }
        session
            .result_rx
            .take()
            .ok_or_else(|| "GDRIVE_OAUTH_CANCELLED".to_string())?
    };
    let result = rx.await.unwrap_or_else(|_| Err("GDRIVE_OAUTH_CANCELLED".into()));
    let mut guard = state.active_oauth.lock().await;
    if guard.as_ref().is_some_and(|s| s.session_id == session_id) {
        *guard = None;
    }
    result
}

#[tauri::command]
pub async fn gdrive_cancel_oauth(state: tauri::State<'_, GDriveState>) -> Result<(), String> {
    cancel_active_oauth(&state).await;
    Ok(())
}

#[tauri::command]
pub async fn gdrive_set_root_folder(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    folder_id: Option<String>,
    folder_name: Option<String>,
) -> Result<GDriveAuthStatus, String> {
    let normalized_id = match folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "root" && *s != "shared")
    {
        None => None,
        Some(id) => {
            if !crate::gdrive_books::valid_drive_id(id) {
                return Err("GDRIVE_INVALID_FOLDER".into());
            }
            Some(id.to_string())
        }
    };
    let normalized_name = normalized_id.as_ref().and_then(|_| {
        folder_name
            .map(|n| n.chars().filter(|c| !c.is_control()).take(120).collect::<String>().trim().to_string())
            .filter(|s| !s.is_empty())
    });
    let saved = update_credentials(&app, |current| {
        let mut next = current.ok_or_else(|| "GDRIVE_NOT_AUTHORIZED".to_string())?;
        next.root_folder_id = normalized_id.clone();
        next.root_folder_name = normalized_name.clone();
        Ok(next)
    })?;
    Ok(status_from_creds(Some(&saved), state.is_invalid()))
}

#[tauri::command]
pub async fn gdrive_disconnect(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
) -> Result<(), String> {
    cancel_active_oauth(&state).await;
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let creds = tauri::async_runtime::spawn_blocking({
        let root = root.clone();
        move || read_credentials(&root)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .flatten();

    if let Some(token) = creds.and_then(|c| c.refresh_token).filter(|s| !s.is_empty()) {
        let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
        if let Ok(client) = build_google_client(proxy.as_ref(), 5) {
            if let Ok(body) = encode_form_body(&[("token", token.as_str())]) {
                let _ = client
                    .post(GOOGLE_REVOKE_URL)
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(body)
                    .send()
                    .await;
            }
        }
    }

    state.clear_token();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CREDENTIALS_WRITE.lock().unwrap_or_else(|e| e.into_inner());
        clear_credentials_files(&root)
    })
    .await
    .map_err(|_| "清理 Google Drive 凭据失败".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_desktop_and_service_account_json() {
        let desktop = r#"{"installed":{"client_id":"123.apps.googleusercontent.com","client_secret":"sec_abc"}}"#;
        assert_eq!(
            parse_imported_json(desktop).unwrap(),
            ImportedGoogleJson::OAuthDesktop {
                client_id: "123.apps.googleusercontent.com".into(),
                client_secret: "sec_abc".into(),
            }
        );

        let no_secret = r#"{"installed":{"client_id":"123.apps.googleusercontent.com"}}"#;
        assert_eq!(
            parse_imported_json(no_secret).unwrap(),
            ImportedGoogleJson::OAuthDesktop {
                client_id: "123.apps.googleusercontent.com".into(),
                client_secret: "".into(),
            }
        );

        let web = r#"{"web":{"client_id":"123.apps.googleusercontent.com","client_secret":"sec"}}"#;
        assert!(parse_imported_json(web)
            .unwrap_err()
            .starts_with("GDRIVE_WEB_CLIENT_UNSUPPORTED"));

        let bad_sa = r#"{"type":"service_account","client_email":"sa@proj.iam.gserviceaccount.com","private_key":"not-a-key"}"#;
        assert!(parse_imported_json(bad_sa)
            .unwrap_err()
            .starts_with("GDRIVE_INVALID_SERVICE_ACCOUNT"));

        assert!(parse_imported_json("not json").is_err());
        assert!(parse_imported_json(r#"{"other":{}}"#).is_err());
    }

    #[test]
    fn service_account_jwt_sign_and_redaction() {
        let output = std::process::Command::new("openssl")
            .args(["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048"])
            .output();
        let Ok(out) = output else {
            return;
        };
        if !out.status.success() {
            return;
        }
        let pem = String::from_utf8(out.stdout).unwrap();
        let email = "homura-reader@demo-project.iam.gserviceaccount.com";
        let sa_json = serde_json::json!({
            "type": "service_account",
            "project_id": "demo-project",
            "client_email": email,
            "private_key": pem
        })
        .to_string();
        let parsed = parse_imported_json(&sa_json).unwrap();
        assert!(matches!(parsed, ImportedGoogleJson::ServiceAccount { .. }));

        let jwt = sign_service_account_jwt(email, &pem).unwrap();
        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);
        let claims: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(claims["iss"].as_str(), Some(email));
        assert_eq!(claims["scope"].as_str(), Some(DRIVE_READONLY_SCOPE));
        assert_eq!(claims["aud"].as_str(), Some(GOOGLE_TOKEN_URL));

        let creds = StoredGDriveCredentials {
            auth_mode: AUTH_MODE_SERVICE_ACCOUNT.into(),
            service_account_email: Some(email.into()),
            service_account_private_key: Some(pem.clone()),
            account_sub: Some(email.into()),
            account_email: Some(email.into()),
            account_name: Some("demo-project".into()),
            ..Default::default()
        };
        let status = status_from_creds(Some(&creds), false);
        assert_eq!(status.auth_mode, AUTH_MODE_SERVICE_ACCOUNT);
        assert!(status.configured);
        assert!(status.authorized);
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(!serialized.contains("PRIVATE KEY"));
    }

    #[test]
    fn pkce_and_callback_parsing_work() {
        let verifier = generate_random_urlsafe(32).unwrap();
        assert!(verifier.len() >= 40);
        let challenge = pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");

        let params = parse_callback_query("GET /callback?code=abc123&state=xyz HTTP/1.1").unwrap();
        assert_eq!(params.get("code").map(String::as_str), Some("abc123"));
        assert_eq!(params.get("state").map(String::as_str), Some("xyz"));
        assert_eq!(
            parse_callback_query("GET /favicon.ico HTTP/1.1").unwrap_err(),
            "GDRIVE_OAUTH_NOT_CALLBACK"
        );
    }

    #[test]
    fn credentials_atomic_roundtrip_and_status_redaction() {
        let dir = std::env::temp_dir().join(format!(
            "homura-gdrive-test-{}",
            generate_random_urlsafe(8).unwrap()
        ));
        let creds = StoredGDriveCredentials {
            auth_mode: AUTH_MODE_OAUTH.into(),
            client_id: "1234567890-abcdef.apps.googleusercontent.com".into(),
            client_secret: "super-secret".into(),
            refresh_token: Some("refresh-secret".into()),
            account_sub: Some("perm_01".into()),
            account_email: Some("reader@example.com".into()),
            account_name: Some("Reader".into()),
            root_folder_id: Some("folder_abc".into()),
            root_folder_name: Some("Books".into()),
            ..Default::default()
        };
        write_credentials_atomic(&dir, &creds).unwrap();
        let loaded = read_credentials(&dir).unwrap().unwrap();
        assert_eq!(loaded.client_id, creds.client_id);
        assert_eq!(loaded.refresh_token, creds.refresh_token);

        let status = status_from_creds(Some(&loaded), false);
        assert!(status.configured);
        assert!(status.authorized);
        assert!(status.has_client_secret);
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(!serialized.contains("super-secret"));
        assert!(!serialized.contains("refresh-secret"));
        if BUILTIN_GDRIVE_JSON.trim().is_empty() {
            assert_eq!(builtin_mode(), None);
            assert!(!status.has_builtin);
            assert_eq!(status.builtin_mode, None);
        }

        clear_credentials_files(&dir).unwrap();
        assert!(read_credentials(&dir).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
