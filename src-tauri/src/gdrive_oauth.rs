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
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex as AsyncMutex};
#[cfg(target_os = "android")]
use webpki_root_certs::TLS_SERVER_ROOT_CERTS;

const CREDENTIALS_FILE: &str = "homura-gdrive-credentials.json";
const CREDENTIALS_TEMP_FILE: &str = ".homura-gdrive-credentials.json.tmp";
const AVATAR_CACHE_FILE: &str = "homura-gdrive-avatar.json";
const AVATAR_CACHE_TEMP_FILE: &str = ".homura-gdrive-avatar.json.tmp";
const MAX_AVATAR_BYTES: usize = 256 * 1024;
const MAX_AVATAR_CACHE_FILE_BYTES: usize = 512 * 1024;
const MAX_CREDENTIAL_BYTES: usize = 64 * 1024;
pub(crate) const MAX_CLIENT_JSON_BYTES: usize = 32 * 1024;
const MAX_CALLBACK_REQUEST_BYTES: usize = 16 * 1024;
const OAUTH_TIMEOUT_SECS: u64 = 180;
const ACCESS_TOKEN_SAFETY_MARGIN: Duration = Duration::from_secs(60);

pub(crate) const GDRIVE_STATUS_UPDATED_EVENT: &str = "gdrive-status-updated";
pub(crate) const ANDROID_RETURN_SCHEME: &str = "com.homura.reader://oauth-done";
// 复用 src/assets/shapes/flower.svg 轮廓作为本地回调/向导页的背景装饰与徽章底托，纯内联零外链。
pub(crate) const FLOWER_PATH: &str = "M194 100C194 102.9 191.9 106.2 189.2 108.8C186.4 111.4 181.4 113.6 177.5 115.4C173.5 117.3 168.5 118.3 165.4 119.9C162.4 121.4 160 122.4 159.1 124.5C158.3 126.6 159.2 129 160.3 132.2C161.4 135.5 164.2 139.8 165.7 143.9C167.2 148 169.1 153.1 169.3 156.8C169.4 160.6 168.5 164.4 166.5 166.5C164.4 168.5 160.6 169.4 156.8 169.3C153.1 169.1 148 167.2 143.9 165.7C139.8 164.2 135.5 161.4 132.2 160.3C129 159.2 126.6 158.3 124.5 159.1C122.4 160 121.4 162.4 119.9 165.4C118.3 168.5 117.3 173.5 115.4 177.5C113.6 181.4 111.4 186.4 108.8 189.2C106.2 191.9 102.9 194 100 194C97.1 194 93.8 191.9 91.2 189.2C88.6 186.4 86.4 181.4 84.6 177.5C82.7 173.5 81.7 168.5 80.1 165.4C78.6 162.4 77.6 160 75.5 159.1C73.4 158.3 71 159.2 67.8 160.3C64.5 161.4 60.2 164.2 56.1 165.7C52 167.2 46.9 169.1 43.2 169.3C39.4 169.4 35.6 168.5 33.5 166.5C31.5 164.4 30.6 160.6 30.7 156.8C30.9 153.1 32.8 148 34.3 143.9C35.8 139.8 38.6 135.5 39.7 132.2C40.8 129 41.7 126.6 40.9 124.5C40 122.4 37.6 121.4 34.6 119.9C31.5 118.3 26.5 117.3 22.5 115.4C18.6 113.6 13.6 111.4 10.8 108.8C8.1 106.2 6 102.9 6 100C6 97.1 8.1 93.8 10.8 91.2C13.6 88.6 18.6 86.4 22.5 84.6C26.5 82.7 31.5 81.7 34.6 80.1C37.6 78.6 40 77.6 40.9 75.5C41.7 73.4 40.8 71 39.7 67.8C38.6 64.5 35.8 60.2 34.3 56.1C32.8 52 30.9 46.9 30.7 43.2C30.6 39.4 31.5 35.6 33.5 33.5C35.6 31.5 39.4 30.6 43.2 30.7C46.9 30.9 52 32.8 56.1 34.3C60.2 35.8 64.5 38.6 67.8 39.7C71 40.8 73.4 41.7 75.5 40.9C77.6 40 78.6 37.6 80.1 34.6C81.7 31.5 82.7 26.5 84.6 22.5C86.4 18.6 88.6 13.6 91.2 10.8C93.8 8.1 97.1 6 100 6C102.9 6 106.2 8.1 108.8 10.8C111.4 13.6 113.6 18.6 115.4 22.5C117.3 26.5 118.3 31.5 119.9 34.6C121.4 37.6 122.4 40 124.5 40.9C126.6 41.7 129 40.8 132.2 39.7C135.5 38.6 139.8 35.8 143.9 34.3C148 32.8 153.1 30.9 156.8 30.7C160.6 30.6 164.4 31.5 166.5 33.5C168.5 35.6 169.4 39.4 169.3 43.2C169.1 46.9 167.2 52 165.7 56.1C164.2 60.2 161.4 64.5 160.3 67.8C159.2 71 158.3 73.4 159.1 75.5C160 77.6 162.4 78.6 165.4 80.1C168.5 81.7 173.5 82.7 177.5 84.6C181.4 86.4 186.4 88.6 189.2 91.2C191.9 93.8 194 97.1 194 100Z";

#[cfg(test)]
const DRIVE_READONLY_SCOPE: &str = "https://www.googleapis.com/auth/drive.readonly";
pub(crate) const DRIVE_APPDATA_SCOPE: &str = "https://www.googleapis.com/auth/drive.appdata";
const DRIVE_COMBINED_SCOPE: &str =
    "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.appdata";
const JWT_BEARER_GRANT: &str = "urn:ietf:params:oauth:grant-type:jwt-bearer";
pub(crate) const AUTH_MODE_OAUTH: &str = "oauth";
pub(crate) const AUTH_MODE_SERVICE_ACCOUNT: &str = "service_account";
const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
pub(crate) const GOOGLE_DRIVE_ABOUT_URL: &str =
    "https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress,displayName,photoLink),storageQuota(limit,usage)";
const BUILTIN_GDRIVE_JSON: &str = include_str!(concat!(env!("OUT_DIR"), "/homura-gdrive-builtin.json"));

static CREDENTIALS_WRITE: Mutex<()> = Mutex::new(());
pub(crate) static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) storage_limit: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) storage_usage: Option<u64>,
    #[serde(default)]
    pub(crate) has_appdata_scope: bool,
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
    pub account_avatar: Option<String>,
    pub storage_limit: Option<u64>,
    pub storage_usage: Option<u64>,
    pub root_folder_id: Option<String>,
    pub root_folder_name: Option<String>,
    pub token_invalid: bool,
    pub has_appdata_scope: bool,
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
    active_guide_cancel: Mutex<Option<oneshot::Sender<()>>>,
}

impl GDriveState {
    pub(crate) fn replace_guide_cancel(&self, tx: Option<oneshot::Sender<()>>) {
        let mut guard = self.active_guide_cancel.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = guard.take() {
            let _ = prev.send(());
        }
        *guard = tx;
    }

    pub(crate) fn stop_guide(&self) {
        self.replace_guide_cancel(None);
    }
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

fn builtin_json_raw() -> Option<String> {
    let embedded = BUILTIN_GDRIVE_JSON.trim();
    if !embedded.is_empty() {
        return Some(embedded.to_string());
    }
    // 开发期直接放入或替换旧 mtime 的 .homura-gdrive.json 时，Cargo 不会自动重跑 build.rs；
    // 仅在 debug 模式回退读取项目根目录文件，避免每次调整本地凭据都需要手动清缓存。
    #[cfg(debug_assertions)]
    {
        let local_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.homura-gdrive.json");
        if let Ok(raw) = std::fs::read_to_string(local_path) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

pub(crate) fn builtin_mode() -> Option<&'static str> {
    let raw = builtin_json_raw()?;
    match parse_imported_json(&raw).ok()? {
        ImportedGoogleJson::ServiceAccount { .. } => Some(AUTH_MODE_SERVICE_ACCOUNT),
        ImportedGoogleJson::OAuthDesktop { .. } => Some(AUTH_MODE_OAUTH),
    }
}

pub(crate) fn status_from_creds(
    creds: Option<&StoredGDriveCredentials>,
    token_invalid: bool,
) -> GDriveAuthStatus {
    status_from_creds_with_avatar(creds, token_invalid, None)
}

pub(crate) fn status_from_creds_with_avatar(
    creds: Option<&StoredGDriveCredentials>,
    token_invalid: bool,
    account_avatar: Option<String>,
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
            account_avatar: None,
            storage_limit: None,
            storage_usage: None,
            root_folder_id: None,
            root_folder_name: None,
            token_invalid: false,
            has_appdata_scope: false,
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
            account_avatar: None,
            storage_limit: None,
            storage_usage: None,
            root_folder_id: creds.root_folder_id.clone(),
            root_folder_name: creds.root_folder_name.clone(),
            token_invalid: ready && token_invalid,
            has_appdata_scope: ready,
            has_builtin,
            builtin_mode: builtin_mode_owned,
        };
    }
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
    GDriveAuthStatus {
        auth_mode: AUTH_MODE_OAUTH.to_string(),
        configured,
        authorized,
        has_client_secret: !creds.client_secret.trim().is_empty(),
        client_id_hint: client_id_hint(&creds.client_id),
        account_sub: creds.account_sub.clone(),
        account_email: creds.account_email.clone(),
        account_name: creds.account_name.clone(),
        account_avatar: safe_avatar,
        storage_limit: if authorized { creds.storage_limit } else { None },
        storage_usage: if authorized { creds.storage_usage } else { None },
        root_folder_id: creds.root_folder_id.clone(),
        root_folder_name: creds.root_folder_name.clone(),
        token_invalid: authorized && token_invalid,
        has_appdata_scope: authorized && creds.has_appdata_scope,
        has_builtin,
        builtin_mode: builtin_mode_owned,
    }
}

pub(crate) fn status_for_root(
    root: &Path,
    creds: Option<&StoredGDriveCredentials>,
    token_invalid: bool,
) -> GDriveAuthStatus {
    let avatar = creds
        .filter(|c| effective_auth_mode(c) == AUTH_MODE_OAUTH)
        .and_then(|c| c.account_sub.as_deref())
        .and_then(|sub| read_cached_avatar(root, sub));
    status_from_creds_with_avatar(creds, token_invalid, avatar)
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
        "scope": DRIVE_COMBINED_SCOPE,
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

pub(crate) fn generate_random_urlsafe(len: usize) -> Result<String, String> {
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
            std::fs::remove_file(path).map_err(|_| "清理 Google Drive 凭据失败".to_string())?;
        }
    }
    clear_avatar_files(root);
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredGDriveAvatar {
    account_sub: String,
    source_url: String,
    data_url: String,
}

fn is_allowed_avatar_url(raw: &str) -> Option<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return None;
    }
    let normalized = if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else {
        trimmed.to_string()
    };
    let parsed = Url::parse(&normalized).ok()?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some_and(|p| p != 443)
    {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let allowed = host == "lh3.googleusercontent.com"
        || host.ends_with(".googleusercontent.com")
        || host.ends_with(".google.com");
    allowed.then_some(parsed)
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

fn read_cached_avatar_record(root: &Path) -> Option<StoredGDriveAvatar> {
    let path = root.join(AVATAR_CACHE_FILE);
    if !path.exists() {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    if bytes.len() > MAX_AVATAR_CACHE_FILE_BYTES {
        return None;
    }
    let record: StoredGDriveAvatar = serde_json::from_slice(&bytes).ok()?;
    sanitize_avatar_data_url(&record.data_url)?;
    Some(record)
}

fn read_cached_avatar(root: &Path, account_sub: &str) -> Option<String> {
    let record = read_cached_avatar_record(root)?;
    if record.account_sub != account_sub {
        return None;
    }
    sanitize_avatar_data_url(&record.data_url).map(str::to_string)
}

fn write_cached_avatar_atomic(root: &Path, record: &StoredGDriveAvatar) -> Result<(), String> {
    if sanitize_avatar_data_url(&record.data_url).is_none() {
        return Err("GDRIVE_INVALID_AVATAR".into());
    }
    let payload = serde_json::to_vec(record).map_err(|_| "头像缓存序列化失败".to_string())?;
    if payload.len() > MAX_AVATAR_CACHE_FILE_BYTES {
        return Err("GDRIVE_INVALID_AVATAR".into());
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

async fn fetch_avatar_data_url(client: &Client, photo_link: &str) -> Option<String> {
    let mut url = is_allowed_avatar_url(photo_link)?;
    let mut response = None;
    for _ in 0..=2 {
        let resp = client
            .get(url.clone())
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .ok()?;
        let status = resp.status();
        if status.is_redirection() {
            let loc = resp.headers().get(header::LOCATION)?.to_str().ok()?;
            let joined = if loc.starts_with("//") {
                format!("https:{loc}")
            } else {
                url.join(loc).ok()?.to_string()
            };
            url = is_allowed_avatar_url(&joined)?;
            continue;
        }
        if status != reqwest::StatusCode::OK {
            return None;
        }
        response = Some(resp);
        break;
    }
    let mut resp = response?;
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)?
        .to_str()
        .ok()?
        .split(';')
        .next()?
        .trim()
        .to_ascii_lowercase();
    let mime = match content_type.as_str() {
        "image/jpeg" | "image/png" | "image/webp" | "image/gif" => content_type,
        _ => return None,
    };
    if let Some(len) = resp.content_length() {
        if len == 0 || len > MAX_AVATAR_BYTES as u64 {
            return None;
        }
    }
    let mut bytes = Vec::with_capacity(16 * 1024);
    while let Some(chunk) = resp.chunk().await.ok()? {
        if bytes.len().saturating_add(chunk.len()) > MAX_AVATAR_BYTES {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return None;
    }
    let data_url = format!("data:{mime};base64,{}", STANDARD.encode(&bytes));
    sanitize_avatar_data_url(&data_url).map(str::to_string)
}

pub(crate) async fn refresh_cached_avatar(
    app: &AppHandle,
    client: &Client,
    account_sub: &str,
    photo_link: Option<&str>,
) -> Option<String> {
    let root = app.path().app_data_dir().ok()?;
    let cached = tauri::async_runtime::spawn_blocking({
        let root = root.clone();
        move || read_cached_avatar_record(&root)
    })
    .await
    .ok()
    .flatten();
    let same_account_cached = cached.filter(|rec| rec.account_sub == account_sub);
    let cleaned_link = photo_link.map(str::trim).filter(|s| !s.is_empty());

    if let Some(link) = cleaned_link {
        if let Some(ref rec) = same_account_cached {
            if rec.source_url == link {
                return Some(rec.data_url.clone());
            }
        }
        if let Some(data_url) = fetch_avatar_data_url(client, link).await {
            let record = StoredGDriveAvatar {
                account_sub: account_sub.to_string(),
                source_url: link.to_string(),
                data_url: data_url.clone(),
            };
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let _ = write_cached_avatar_atomic(&root, &record);
            })
            .await;
            return Some(data_url);
        }
    }
    same_account_cached.map(|rec| rec.data_url)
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
    scope: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AboutResponse {
    user: Option<AboutUser>,
    storage_quota: Option<RawStorageQuota>,
}

#[derive(Deserialize)]
struct RawStorageQuota {
    limit: Option<String>,
    usage: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AboutUser {
    pub(crate) permission_id: Option<String>,
    pub(crate) email_address: Option<String>,
    pub(crate) display_name: Option<String>,
    pub(crate) photo_link: Option<String>,
}

pub(crate) struct DriveAboutInfo {
    pub(crate) user: AboutUser,
    pub(crate) storage_limit: Option<u64>,
    pub(crate) storage_usage: Option<u64>,
}

pub(crate) async fn fetch_drive_about(
    client: &Client,
    access_token: &str,
) -> Result<DriveAboutInfo, String> {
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
    let user = parsed
        .user
        .ok_or_else(|| "GDRIVE_INVALID_RESPONSE".to_string())?;
    let (storage_limit, storage_usage) = match parsed.storage_quota {
        Some(q) => (
            q.limit.as_deref().and_then(|s| s.parse::<u64>().ok()),
            q.usage.as_deref().and_then(|s| s.parse::<u64>().ok()),
        ),
        None => (None, None),
    };
    Ok(DriveAboutInfo {
        user,
        storage_limit,
        storage_usage,
    })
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
            scope: None,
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

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallbackTheme {
    pub(crate) locale: Option<String>,
    pub(crate) mode: Option<String>,
    pub(crate) primary: Option<String>,
    pub(crate) on_primary: Option<String>,
    pub(crate) primary_container: Option<String>,
    pub(crate) on_primary_container: Option<String>,
    pub(crate) secondary_container: Option<String>,
    pub(crate) tertiary_container: Option<String>,
    pub(crate) canvas: Option<String>,
}

pub(crate) fn sanitize_hex_color(raw: Option<&str>) -> Option<&str> {
    let trimmed = raw?.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        Some(trimmed)
    } else {
        None
    }
}

pub(crate) fn html_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

#[derive(Clone, Copy)]
pub(crate) enum CallbackLang {
    Zh,
    En,
    Ja,
}

impl CallbackLang {
    pub(crate) fn from_opt(raw: Option<&str>) -> Self {
        match raw {
            Some("en") => Self::En,
            Some("ja") => Self::Ja,
            _ => Self::Zh,
        }
    }

    pub(crate) fn html_lang(self) -> &'static str {
        match self {
            Self::Zh => "zh-CN",
            Self::En => "en",
            Self::Ja => "ja",
        }
    }
}

struct CallbackAccount<'a> {
    name: Option<&'a str>,
    email: Option<&'a str>,
    avatar_data_url: Option<&'a str>,
}

fn callback_error_copy(lang: CallbackLang, code: &str) -> (&'static str, &'static str) {
    match code {
        "GDRIVE_OAUTH_CANCELLED" => match lang {
            CallbackLang::Zh => ("已取消授权", "你已取消 Google Drive 授权，可返回 HOMURA 重新发起连接。"),
            CallbackLang::En => ("Authorization canceled", "You canceled Google Drive authorization. Return to HOMURA to try again."),
            CallbackLang::Ja => ("認証をキャンセルしました", "Google Drive の認証がキャンセルされました。HOMURA に戻ってやり直せます。"),
        },
        "GDRIVE_INVALID_CLIENT" => match lang {
            CallbackLang::Zh => ("客户端配置无效", "请检查 HOMURA 中填写的 Client ID / Client Secret 或重新导入 JSON 文件。"),
            CallbackLang::En => ("Invalid client config", "Check your Client ID / Client Secret in HOMURA or re-import the JSON file."),
            CallbackLang::Ja => ("クライアント設定が無効です", "HOMURA の Client ID / Client Secret を確認するか、JSON を再インポートしてください。"),
        },
        "GDRIVE_NO_REFRESH_TOKEN" => match lang {
            CallbackLang::Zh => ("未收到刷新令牌", "Google 未返回刷新令牌，请在账号权限中移除旧授权后重新登录。"),
            CallbackLang::En => ("Missing refresh token", "Google did not return a refresh token. Revoke previous access and sign in again."),
            CallbackLang::Ja => ("リフレッシュトークンがありません", "Google からリフレッシュトークンが返されませんでした。既存の許可を取り消してから再ログインしてください。"),
        },
        "GDRIVE_AUTH_EXPIRED" => match lang {
            CallbackLang::Zh => ("授权已失效", "当前授权码已过期或被使用，请返回 HOMURA 重新发起授权。"),
            CallbackLang::En => ("Authorization expired", "This authorization code has expired. Return to HOMURA and try again."),
            CallbackLang::Ja => ("認証の有効期限が切れました", "認証コードの期限が切れました。HOMURA に戻って再試行してください。"),
        },
        "GDRIVE_TIMEOUT" => match lang {
            CallbackLang::Zh => ("连接 Google 超时", "交换令牌时请求超时，请检查网络或系统代理后返回 HOMURA 重试。"),
            CallbackLang::En => ("Connection timed out", "Timed out while contacting Google. Check your network or proxy and try again."),
            CallbackLang::Ja => ("接続がタイムアウトしました", "Google との通信がタイムアウトしました。ネットワークまたはプロキシを確認して再試行してください。"),
        },
        "GDRIVE_NETWORK" => match lang {
            CallbackLang::Zh => ("网络异常", "无法连接 Google 服务，请检查网络或系统代理后返回 HOMURA 重试。"),
            CallbackLang::En => ("Network error", "Unable to reach Google services. Check your network or proxy and try again."),
            CallbackLang::Ja => ("ネットワークエラー", "Google サービスに接続できませんでした。ネットワークまたはプロキシを確認してください。"),
        },
        "GDRIVE_FORBIDDEN" => match lang {
            CallbackLang::Zh => ("访问被拒绝", "请确认 Google Cloud 项目已启用 Google Drive API 且账号在测试用户列表中。"),
            CallbackLang::En => ("Access denied", "Ensure the Google Drive API is enabled and your account is listed as a test user."),
            CallbackLang::Ja => ("アクセスが拒否されました", "Google Drive API が有効で、アカウントがテストユーザーに登録されていることを確認してください。"),
        },
        "GDRIVE_OAUTH_INVALID_STATE" => match lang {
            CallbackLang::Zh => ("校验参数不匹配", "已安全拒绝本次异常回调，请返回 HOMURA 重新发起授权。"),
            CallbackLang::En => ("Invalid state", "This callback could not be verified and was safely rejected. Please try again from HOMURA."),
            CallbackLang::Ja => ("検証エラー", "コールバックを検証できなかったため拒否しました。HOMURA からやり直してください。"),
        },
        "GDRIVE_OAUTH_INVALID_CALLBACK" => match lang {
            CallbackLang::Zh => ("回调请求无效", "未收到有效的授权码，请返回 HOMURA 重新发起授权。"),
            CallbackLang::En => ("Invalid callback", "No valid authorization code was received. Please try again from HOMURA."),
            CallbackLang::Ja => ("無効なコールバック", "有効な認証コードを受け取れませんでした。HOMURA からやり直してください。"),
        },
        _ => match lang {
            CallbackLang::Zh => ("授权未完成", "连接 Google Drive 时发生错误，请返回 HOMURA 查看详情并重试。"),
            CallbackLang::En => ("Authorization failed", "Could not connect to Google Drive. Return to HOMURA for details and retry."),
            CallbackLang::Ja => ("認証が完了しませんでした", "Google Drive への接続中にエラーが発生しました。HOMURA に戻って詳細を確認してください。"),
        },
    }
}

fn callback_html(
    success: bool,
    title: &str,
    message: &str,
    account: Option<CallbackAccount<'_>>,
    theme: Option<&CallbackTheme>,
    is_android: bool,
) -> String {
    let lang = CallbackLang::from_opt(theme.and_then(|t| t.locale.as_deref()));
    let mode = theme
        .and_then(|t| t.mode.as_deref())
        .filter(|m| matches!(*m, "light" | "dark" | "pure-black"));
    let primary = sanitize_hex_color(theme.and_then(|t| t.primary.as_deref())).unwrap_or("#6C4AB2");
    let on_primary = sanitize_hex_color(theme.and_then(|t| t.on_primary.as_deref())).unwrap_or("#FFFFFF");
    let primary_container = sanitize_hex_color(theme.and_then(|t| t.primary_container.as_deref())).unwrap_or("#E3DCFF");
    let on_primary_container = sanitize_hex_color(theme.and_then(|t| t.on_primary_container.as_deref())).unwrap_or("#240F48");
    let secondary_container = sanitize_hex_color(theme.and_then(|t| t.secondary_container.as_deref())).unwrap_or("#E4DFF6");
    let tertiary_container = sanitize_hex_color(theme.and_then(|t| t.tertiary_container.as_deref())).unwrap_or("#FFD3E6");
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
                    .unwrap_or_else(|| "G".to_string());
                let avatar_html = acc
                    .avatar_data_url
                    .and_then(sanitize_avatar_data_url)
                    .map(|url| format!("<img class=\"acct-avatar-img\" src=\"{url}\" alt=\"\" />"))
                    .unwrap_or_else(|| html_escape(&avatar_char));
                let esc_primary = html_escape(primary_line);
                let sub_html = match (name, email) {
                    (Some(_), Some(e)) => format!("<span class=\"acct-sub\">{}</span>", html_escape(e)),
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
:root{{
  --primary:{primary};
  --on-primary:{on_primary};
  --primary-container:{primary_container};
  --on-primary-container:{on_primary_container};
  --secondary-container:{secondary_container};
  --tertiary-container:{tertiary_container};
  --canvas:{canvas_light};
  --surface:#FFFFFF;
  --surface-low:#F8F7FA;
  --on-surface:#1B1B1F;
  --on-surface-variant:#5B5864;
  --outline-variant:#DCD8E4;
  --err-container:#FFDAD6;
  --on-err-container:#410002;
  --deco-flower:color-mix(in oklab,#D9A4B5 80%,var(--tertiary-container));
  --deco-cloud:color-mix(in oklab,#B9B5E1 80%,var(--primary-container));
  --deco-opacity:.24;
  --card-border:transparent;
  --card-shadow:0 1px 2px -1px rgba(27,27,31,.06),0 8px 24px -8px rgba(27,27,31,.09),0 20px 48px -18px rgba(27,27,31,.08);
}}
@media (prefers-color-scheme:dark){{
  html:not([data-mode="light"]){{
    --canvas:{canvas_dark};
    --surface:color-mix(in oklab,#181818 84%,var(--secondary-container));
    --surface-low:color-mix(in oklab,#202024 82%,var(--secondary-container));
    --on-surface:#E2E6EC;
    --on-surface-variant:#B9B7C2;
    --outline-variant:color-mix(in oklab,#3A3A3A 86%,var(--secondary-container));
    --err-container:#8C1D18;
    --on-err-container:#F9DEDC;
    --deco-opacity:.11;
    --card-border:color-mix(in oklab,var(--outline-variant) 55%,transparent);
    --card-shadow:none;
  }}
}}
html[data-mode="dark"]{{
  --canvas:{canvas_dark};
  --surface:color-mix(in oklab,#181818 84%,var(--secondary-container));
  --surface-low:color-mix(in oklab,#202024 82%,var(--secondary-container));
  --on-surface:#E2E6EC;
  --on-surface-variant:#B9B7C2;
  --outline-variant:color-mix(in oklab,#3A3A3A 86%,var(--secondary-container));
  --err-container:#8C1D18;
  --on-err-container:#F9DEDC;
  --deco-opacity:.11;
  --card-border:color-mix(in oklab,var(--outline-variant) 55%,transparent);
  --card-shadow:none;
}}
html[data-mode="dark"][data-black="pure"]{{
  --canvas:#000000;
  --surface:color-mix(in oklab,#000000 72%,#202024);
  --surface-low:color-mix(in oklab,#000000 58%,#25252A);
  --card-border:color-mix(in oklab,var(--outline-variant) 62%,transparent);
}}
*{{box-sizing:border-box;}}
body{{
  margin:0;
  min-height:100svh;
  display:grid;
  place-items:center;
  padding:24px;
  overflow:hidden;
  position:relative;
  background:var(--canvas);
  color:var(--on-surface);
  font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI','PingFang SC','Hiragino Sans GB','Noto Sans CJK SC',sans-serif;
  -webkit-font-smoothing:antialiased;
}}
.bg-deco{{
  position:fixed;
  inset:0;
  pointer-events:none;
  overflow:hidden;
  z-index:0;
}}
.deco-shape{{
  position:absolute;
  opacity:var(--deco-opacity);
}}
.deco-flower{{
  width:clamp(220px,34vw,380px);
  height:auto;
  right:-68px;
  bottom:-76px;
  fill:var(--deco-flower);
  transform:rotate(-14deg);
}}
.deco-cloud{{
  width:clamp(240px,36vw,400px);
  height:auto;
  left:-88px;
  top:-84px;
  fill:var(--deco-cloud);
  transform:rotate(12deg);
}}
.card{{
  position:relative;
  z-index:1;
  width:100%;
  max-width:440px;
  padding:32px 28px 28px;
  border-radius:28px;
  background:var(--surface);
  border:1px solid var(--card-border);
  box-shadow:var(--card-shadow);
  text-align:center;
  animation:card-in 360ms cubic-bezier(.05,.7,.1,1) both;
}}
.eyebrow{{
  display:inline-flex;
  align-items:center;
  gap:7px;
  height:28px;
  padding:0 12px;
  border-radius:999px;
  background:var(--surface-low);
  color:var(--on-surface-variant);
  font-size:12px;
  font-weight:600;
  letter-spacing:.02em;
}}
.eyebrow-dot{{
  width:7px;
  height:7px;
  border-radius:50%;
  background:var(--primary);
}}
.badge{{
  position:relative;
  display:grid;
  place-items:center;
  width:78px;
  height:78px;
  margin:22px auto 18px;
  animation:badge-pop 460ms 60ms cubic-bezier(.34,1.56,.64,1) both;
}}
.badge-bg{{
  position:absolute;
  inset:0;
  width:100%;
  height:100%;
}}
.badge.is-ok .badge-bg{{fill:var(--primary-container);}}
.badge.is-ok{{color:var(--on-primary-container);}}
.badge.is-err .badge-bg{{fill:var(--err-container);}}
.badge.is-err{{color:var(--on-err-container);}}
.glyph{{
  position:relative;
  width:34px;
  height:34px;
}}
h1{{
  margin:0 0 10px;
  font-size:22px;
  line-height:1.3;
  font-weight:700;
  letter-spacing:-.01em;
}}
.desc{{
  margin:0 auto;
  max-width:34ch;
  font-size:14px;
  line-height:1.65;
  color:var(--on-surface-variant);
  overflow-wrap:anywhere;
}}
.acct-chip{{
  display:inline-flex;
  align-items:center;
  gap:10px;
  max-width:100%;
  margin:20px auto 0;
  padding:7px 14px 7px 7px;
  border-radius:999px;
  background:var(--surface-low);
  border:1px solid color-mix(in oklab,var(--outline-variant) 55%,transparent);
  text-align:left;
}}
.acct-avatar{{
  flex:none;
  display:grid;
  place-items:center;
  width:30px;
  height:30px;
  border-radius:50%;
  background:var(--secondary-container);
  color:var(--on-primary-container);
  font-size:13px;
  font-weight:700;
  overflow:hidden;
}}
.acct-avatar-img{{
  display:block;
  width:100%;
  height:100%;
  object-fit:cover;
}}
.acct-copy{{
  display:grid;
  gap:1px;
  min-width:0;
}}
.acct-name{{
  font-size:13px;
  font-weight:600;
  line-height:1.3;
  color:var(--on-surface);
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}}
.acct-sub{{
  font-size:11.5px;
  line-height:1.3;
  color:var(--on-surface-variant);
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}}
.actions{{
  display:grid;
  justify-items:center;
  gap:10px;
  margin-top:24px;
}}
.hint{{
  margin:0;
  font-size:12px;
  color:var(--on-surface-variant);
}}
.btn{{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  min-height:42px;
  padding:0 24px;
  border:0;
  border-radius:999px;
  font:inherit;
  font-size:14px;
  font-weight:600;
  text-decoration:none;
  cursor:pointer;
  transition:filter 160ms ease,transform 160ms ease,opacity 160ms ease;
}}
.btn.is-primary{{
  background:var(--primary);
  color:var(--on-primary);
}}
.btn.is-tonal{{
  background:var(--primary-container);
  color:var(--on-primary-container);
}}
.btn:hover:not(:disabled){{filter:brightness(.96);}}
.btn:active:not(:disabled){{transform:scale(.97);}}
.btn:disabled{{opacity:.58;cursor:default;}}
.btn:focus-visible{{
  outline:2px solid var(--primary);
  outline-offset:3px;
}}
@keyframes card-in{{
  from{{opacity:0;transform:translateY(10px) scale(.98);}}
  to{{opacity:1;transform:translateY(0) scale(1);}}
}}
@keyframes badge-pop{{
  from{{opacity:0;transform:scale(.76) rotate(-10deg);}}
  to{{opacity:1;transform:scale(1) rotate(0);}}
}}
@media (max-width:480px){{
  body{{padding:16px;}}
  .card{{padding:28px 20px 24px;border-radius:24px;}}
}}
@media (prefers-reduced-motion:reduce){{
  .card,.badge{{animation:none;}}
  .btn{{transition:none;}}
}}
</style></head><body><div class="bg-deco" aria-hidden="true"><svg class="deco-shape deco-cloud" viewBox="0 0 200 200"><path d="{flower_path}"/></svg><svg class="deco-shape deco-flower" viewBox="0 0 200 200"><path d="{flower_path}"/></svg></div><main class="card"><div class="eyebrow"><span class="eyebrow-dot" aria-hidden="true"></span><span>HOMURA × Google Drive</span></div><div class="{badge_class}"><svg class="badge-bg" viewBox="0 0 200 200" aria-hidden="true"><path d="{flower_path}"/></svg>{badge_glyph}</div><h1>{esc_title}</h1><p class="desc">{esc_message}</p>{account_chip}{actions_html}</main></body></html>"##,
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
    let creds = tauri::async_runtime::spawn_blocking({
        let root = root.clone();
        move || read_credentials(&root)
    })
    .await
    .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())??;
    Ok(status_for_root(&root, creds.as_ref(), state.is_invalid()))
}

fn save_client_config_inner(
    app: &AppHandle,
    state: &GDriveState,
    client_id: &str,
    client_secret: &str,
) -> Result<GDriveAuthStatus, String> {
    let valid_id = validate_client_id(client_id)?;
    let valid_secret = validate_client_secret(client_secret)?;
    let mut client_changed = false;
    let saved = update_credentials(app, |current| {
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
            next.storage_limit = None;
            next.storage_usage = None;
            next.has_appdata_scope = false;
        } else if !valid_secret.is_empty() {
            next.client_secret = valid_secret.clone();
        }
        Ok(next)
    })?;
    if client_changed {
        state.clear_token();
        if let Ok(root) = app.path().app_data_dir() {
            clear_avatar_files(&root);
        }
    }
    let root = app.path().app_data_dir().ok();
    Ok(match root {
        Some(ref dir) => status_for_root(dir, Some(&saved), state.is_invalid()),
        None => status_from_creds(Some(&saved), state.is_invalid()),
    })
}

#[tauri::command]
pub async fn gdrive_save_client_config(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    client_id: String,
    client_secret: String,
) -> Result<GDriveAuthStatus, String> {
    save_client_config_inner(&app, &state, &client_id, &client_secret)
}

pub(crate) fn apply_imported_client_json(
    app: &AppHandle,
    state: &GDriveState,
    raw_json: &str,
) -> Result<GDriveAuthStatus, String> {
    match parse_imported_json(raw_json)? {
        ImportedGoogleJson::ServiceAccount {
            client_email,
            private_key,
            project_id,
        } => {
            let saved = update_credentials(app, |current| {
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
                next.storage_limit = None;
                next.storage_usage = None;
                next.has_appdata_scope = true;
                Ok(next)
            })?;
            state.clear_token();
            if let Ok(root) = app.path().app_data_dir() {
                clear_avatar_files(&root);
            }
            Ok(status_from_creds(Some(&saved), false))
        }
        ImportedGoogleJson::OAuthDesktop {
            client_id,
            client_secret,
        } => save_client_config_inner(app, state, &client_id, &client_secret),
    }
}

#[tauri::command]
pub async fn gdrive_import_client_json(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    raw_json: String,
) -> Result<GDriveAuthStatus, String> {
    apply_imported_client_json(&app, &state, &raw_json)
}

#[tauri::command]
pub async fn gdrive_activate_builtin(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
) -> Result<GDriveAuthStatus, String> {
    let raw = builtin_json_raw().ok_or_else(|| "GDRIVE_NO_BUILTIN".to_string())?;
    gdrive_import_client_json(app, state, raw).await
}

pub(crate) async fn start_oauth_session(
    app: AppHandle,
    state: &GDriveState,
    theme: Option<CallbackTheme>,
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

    cancel_active_oauth(state).await;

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
            ("scope", DRIVE_COMBINED_SCOPE),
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
    let callback_theme = theme;
    let is_android = cfg!(target_os = "android");
    tauri::async_runtime::spawn(async move {
        let deadline = Instant::now() + Duration::from_secs(OAUTH_TIMEOUT_SECS);
        let lang = CallbackLang::from_opt(callback_theme.as_ref().and_then(|t| t.locale.as_deref()));

        let (callback_code, mut pending_stream) = loop {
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
                    let (title, msg) = callback_error_copy(lang, "GDRIVE_OAUTH_INVALID_CALLBACK");
                    write_http_html(
                        &mut stream,
                        "400 Bad Request",
                        &callback_html(false, title, msg, None, callback_theme.as_ref(), is_android),
                    )
                    .await;
                    continue;
                }
            };
            if params.get("state").map(String::as_str) != Some(oauth_state.as_str()) {
                let (title, msg) = callback_error_copy(lang, "GDRIVE_OAUTH_INVALID_STATE");
                write_http_html(
                    &mut stream,
                    "400 Bad Request",
                    &callback_html(false, title, msg, None, callback_theme.as_ref(), is_android),
                )
                .await;
                continue;
            }
            if let Some(err) = params.get("error") {
                let code = if err == "access_denied" {
                    "GDRIVE_OAUTH_CANCELLED"
                } else {
                    "GDRIVE_OAUTH_DENIED"
                };
                let (title, msg) = callback_error_copy(lang, code);
                write_http_html(
                    &mut stream,
                    "200 OK",
                    &callback_html(false, title, msg, None, callback_theme.as_ref(), is_android),
                )
                .await;
                let _ = result_tx.send(Err(code.into()));
                return;
            }
            let Some(code) = params.get("code").filter(|s| !s.is_empty()).cloned() else {
                let (title, msg) = callback_error_copy(lang, "GDRIVE_OAUTH_INVALID_CALLBACK");
                write_http_html(
                    &mut stream,
                    "400 Bad Request",
                    &callback_html(false, title, msg, None, callback_theme.as_ref(), is_android),
                )
                .await;
                let _ = result_tx.send(Err("GDRIVE_OAUTH_INVALID_CALLBACK".into()));
                return;
            };
            // 先完成 Token 交换与用户信息拉取，再向浏览器返回真实结果页。
            break (code, stream);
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
            let about = fetch_drive_about(&client, &access_token).await?;
            let user = about.user;
            let account_sub = user
                .permission_id
                .clone()
                .filter(|s| !s.is_empty())
                .or_else(|| user.email_address.clone().filter(|s| !s.is_empty()))
                .ok_or_else(|| "GDRIVE_INVALID_RESPONSE".to_string())?;
            let avatar = refresh_cached_avatar(
                &state_arc,
                &client,
                &account_sub,
                user.photo_link.as_deref(),
            )
            .await;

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
                next.storage_limit = about.storage_limit;
                next.storage_usage = about.storage_usage;
                next.has_appdata_scope = token_resp
                    .scope
                    .as_deref()
                    .map_or(true, |s| s.split_whitespace().any(|item| item == DRIVE_APPDATA_SCOPE));
                if account_changed {
                    next.root_folder_id = None;
                    next.root_folder_name = None;
                }
                Ok(next)
            })?;
            let app_state = state_arc.state::<GDriveState>();
            app_state.set_token(access_token, expires_in);
            Ok(status_from_creds_with_avatar(Some(&saved), false, avatar))
        }
        .await;

        match &result {
            Ok(status) => {
                state_arc.state::<GDriveState>().stop_guide();
                let _ = state_arc.emit(GDRIVE_STATUS_UPDATED_EVENT, status);
                let (title, msg) = match lang {
                    CallbackLang::Zh => ("已连接 Google Drive", "授权已完成，你的云端书库现在可以在 HOMURA 中浏览与按需阅读。"),
                    CallbackLang::En => ("Google Drive connected", "Authorization is complete. Your cloud library is ready to browse and read in HOMURA."),
                    CallbackLang::Ja => ("Google Drive に接続しました", "認証が完了しました。クラウドの本棚を HOMURA で閲覧して読めます。"),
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
                    is_android,
                );
                write_http_html(&mut pending_stream, "200 OK", &html).await;
                #[cfg(desktop)]
                if let Some(window) = state_arc.get_webview_window("main") {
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
                    is_android,
                );
                write_http_html(&mut pending_stream, "200 OK", &html).await;
            }
        }

        let _ = result_tx.send(result);
    });

    Ok(GDriveOAuthStart {
        auth_url,
        session_id,
    })
}

#[tauri::command]
pub async fn gdrive_start_oauth(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    theme: Option<CallbackTheme>,
) -> Result<GDriveOAuthStart, String> {
    start_oauth_session(app, &state, theme).await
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
    let root = app.path().app_data_dir().ok();
    Ok(match root {
        Some(ref dir) => status_for_root(dir, Some(&saved), state.is_invalid()),
        None => status_from_creds(Some(&saved), state.is_invalid()),
    })
}

#[tauri::command]
pub async fn gdrive_disconnect(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
) -> Result<(), String> {
    state.stop_guide();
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
        assert_eq!(claims["scope"].as_str(), Some(DRIVE_COMBINED_SCOPE));
        assert!(claims["scope"].as_str().unwrap().contains(DRIVE_READONLY_SCOPE));
        assert!(claims["scope"].as_str().unwrap().contains(DRIVE_APPDATA_SCOPE));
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
        assert!(status.has_appdata_scope);
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(!serialized.contains("PRIVATE KEY"));
    }

    #[test]
    fn has_appdata_scope_defaults_false_for_legacy_oauth_credentials() {
        let legacy_json = r#"{
            "authMode": "oauth",
            "clientId": "1234567890-abcdef.apps.googleusercontent.com",
            "clientSecret": "sec",
            "refreshToken": "ref",
            "accountSub": "perm_legacy"
        }"#;
        let legacy: StoredGDriveCredentials = serde_json::from_str(legacy_json).unwrap();
        assert!(!legacy.has_appdata_scope);
        let legacy_status = status_from_creds(Some(&legacy), false);
        assert!(legacy_status.authorized);
        assert!(!legacy_status.has_appdata_scope);
        let legacy_value = serde_json::to_value(&legacy_status).unwrap();
        assert_eq!(legacy_value["hasAppdataScope"], serde_json::json!(false));

        let upgraded = StoredGDriveCredentials {
            has_appdata_scope: true,
            ..legacy
        };
        let upgraded_status = status_from_creds(Some(&upgraded), false);
        assert!(upgraded_status.has_appdata_scope);
        let upgraded_value = serde_json::to_value(&upgraded_status).unwrap();
        assert_eq!(upgraded_value["hasAppdataScope"], serde_json::json!(true));

        let legacy_sa_json = r#"{
            "authMode": "service_account",
            "serviceAccountEmail": "sa@proj.iam.gserviceaccount.com",
            "serviceAccountPrivateKey": "dummy"
        }"#;
        let legacy_sa: StoredGDriveCredentials = serde_json::from_str(legacy_sa_json).unwrap();
        assert!(!legacy_sa.has_appdata_scope);
        // 服务账号每次签名 JWT 均携带 drive.appdata，无需强制重导入。
        let legacy_sa_status = status_from_creds(Some(&legacy_sa), false);
        assert!(legacy_sa_status.authorized);
        assert!(legacy_sa_status.has_appdata_scope);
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
        if builtin_json_raw().is_none() {
            assert_eq!(builtin_mode(), None);
            assert!(!status.has_builtin);
            assert_eq!(status.builtin_mode, None);
        }

        clear_credentials_files(&dir).unwrap();
        assert!(read_credentials(&dir).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn callback_html_sanitizes_theme_escapes_account_and_splits_platforms() {
        assert_eq!(sanitize_hex_color(Some("#0066AD")), Some("#0066AD"));
        assert_eq!(sanitize_hex_color(Some("red;background:url(x)")), None);
        assert_eq!(sanitize_hex_color(Some("#fff")), None);

        assert_eq!(
            html_escape("<script>\"a\" & 'b'</script>"),
            "&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;"
        );

        let theme = CallbackTheme {
            locale: Some("en".into()),
            mode: Some("pure-black".into()),
            primary: Some("#0066AD".into()),
            on_primary: Some("#FFFFFF".into()),
            primary_container: Some("red;evil".into()),
            ..Default::default()
        };
        let desktop_ok = callback_html(
            true,
            "Google Drive connected",
            "Ready to read.",
            Some(CallbackAccount {
                name: Some("<Alice>".into()),
                email: Some("alice@example.com".into()),
                avatar_data_url: Some("data:image/png;base64,iVBORw0KGgo=".into()),
            }),
            Some(&theme),
            false,
        );
        assert!(desktop_ok.contains("lang=\"en\""));
        assert!(desktop_ok.contains("data-mode=\"dark\" data-black=\"pure\""));
        assert!(desktop_ok.contains("--primary:#0066AD;"));
        assert!(desktop_ok.contains("--primary-container:#E3DCFF;"));
        assert!(desktop_ok.contains("&lt;Alice&gt;"));
        assert!(!desktop_ok.contains("<Alice>"));
        assert!(desktop_ok.contains("<img class=\"acct-avatar-img\""));
        assert!(desktop_ok.contains("data:image/png;base64,iVBORw0KGgo="));
        assert!(desktop_ok.contains("Close tab"));
        assert!(!desktop_ok.contains("com.homura.reader://"));

        let android_ok = callback_html(
            true,
            "已连接 Google Drive",
            "已完成授权。",
            Some(CallbackAccount {
                name: Some("Reader".into()),
                email: Some("reader@example.com".into()),
                avatar_data_url: Some("data:image/svg+xml;base64,PHN2Zz4=".into()),
            }),
            None,
            true,
        );
        assert!(android_ok.contains("com.homura.reader://oauth-done"));
        assert!(android_ok.contains("返回 HOMURA"));
        assert!(!android_ok.contains("<img class=\"acct-avatar-img\""));
        assert!(!android_ok.contains("PHN2Zz4="));

        let (err_title, err_msg) = callback_error_copy(CallbackLang::Ja, "GDRIVE_INVALID_CLIENT");
        let err_page = callback_html(false, err_title, err_msg, None, None, false);
        assert!(err_page.contains("is-err"));
        assert!(err_page.contains(err_title));
    }

    #[test]
    fn gdrive_avatar_url_and_data_url_security() {
        assert!(is_allowed_avatar_url("https://lh3.googleusercontent.com/a/avatar=s96-c").is_some());
        assert!(is_allowed_avatar_url("//lh3.googleusercontent.com/a/avatar=s96-c").is_some());
        assert!(is_allowed_avatar_url("https://accounts.google.com/photo.png").is_some());
        assert!(is_allowed_avatar_url("http://lh3.googleusercontent.com/a/avatar").is_none());
        assert!(is_allowed_avatar_url("https://evilgoogleusercontent.com/a/avatar").is_none());
        assert!(is_allowed_avatar_url("https://evil.example/a/avatar.png").is_none());
        assert!(is_allowed_avatar_url("https://user:pass@lh3.googleusercontent.com/a").is_none());

        assert!(sanitize_avatar_data_url("data:image/png;base64,iVBORw0KGgo=").is_some());
        assert!(sanitize_avatar_data_url("data:image/jpeg;base64,/9j/4AAQ").is_some());
        assert!(sanitize_avatar_data_url("data:image/svg+xml;base64,PHN2Zz4=").is_none());
        assert!(sanitize_avatar_data_url("https://lh3.googleusercontent.com/a").is_none());
        assert!(sanitize_avatar_data_url("data:image/png;base64,bad\"quote").is_none());
    }

    #[test]
    fn gdrive_avatar_cache_roundtrip_and_cleanup() {
        let dir = std::env::temp_dir().join(format!(
            "homura-gdrive-avatar-test-{}",
            generate_random_urlsafe(8).unwrap()
        ));
        let record = StoredGDriveAvatar {
            account_sub: "perm_01".into(),
            source_url: "https://lh3.googleusercontent.com/a/one".into(),
            data_url: "data:image/png;base64,iVBORw0KGgo=".into(),
        };
        write_cached_avatar_atomic(&dir, &record).unwrap();
        assert_eq!(
            read_cached_avatar(&dir, "perm_01").as_deref(),
            Some("data:image/png;base64,iVBORw0KGgo=")
        );
        assert_eq!(read_cached_avatar(&dir, "perm_other"), None);

        clear_credentials_files(&dir).unwrap();
        assert_eq!(read_cached_avatar(&dir, "perm_01"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn dump_gdrive_html_previews() {
        let dir = std::path::PathBuf::from("/tmp/homura-gdrive-preview");
        std::fs::create_dir_all(&dir).unwrap();

        let light = CallbackTheme {
            locale: Some("zh-CN".into()),
            mode: Some("light".into()),
            ..Default::default()
        };
        let dark = CallbackTheme {
            locale: Some("zh-CN".into()),
            mode: Some("dark".into()),
            ..Default::default()
        };
        let pure_black = CallbackTheme {
            locale: Some("en".into()),
            mode: Some("pure-black".into()),
            primary: Some("#0066AD".into()),
            primary_container: Some("#CBE5FF".into()),
            on_primary_container: Some("#00203D".into()),
            secondary_container: Some("#D3E5F8".into()),
            ..Default::default()
        };

        let samples = [
            (
                "desktop-success-light.html",
                callback_html(
                    true,
                    "已连接 Google Drive",
                    "授权已完成，你的云端书库现在可以在 HOMURA 中浏览与按需阅读。",
                    Some(CallbackAccount {
                        name: Some("HOMURA Reader".into()),
                        email: Some("reader@example.com".into()),
                        avatar_data_url: None,
                    }),
                    Some(&light),
                    false,
                ),
            ),
            (
                "desktop-success-dark.html",
                callback_html(
                    true,
                    "已连接 Google Drive",
                    "授权已完成，你的云端书库现在可以在 HOMURA 中浏览与按需阅读。",
                    Some(CallbackAccount {
                        name: Some("HOMURA Reader".into()),
                        email: Some("reader@example.com".into()),
                        avatar_data_url: None,
                    }),
                    Some(&dark),
                    false,
                ),
            ),
            (
                "desktop-error-pure-black.html",
                callback_html(
                    false,
                    "Invalid client config",
                    "Check your Client ID / Client Secret in HOMURA or re-import the JSON file.",
                    None,
                    Some(&pure_black),
                    false,
                ),
            ),
            (
                "android-success-light.html",
                callback_html(
                    true,
                    "已连接 Google Drive",
                    "授权已完成，你的云端书库现在可以在 HOMURA 中浏览与按需阅读。",
                    Some(CallbackAccount {
                        name: Some("HOMURA Reader".into()),
                        email: Some("reader@example.com".into()),
                        avatar_data_url: None,
                    }),
                    Some(&light),
                    true,
                ),
            ),
        ];

        for (name, html) in samples {
            let path = dir.join(name);
            std::fs::write(&path, html).unwrap();
            println!("PREVIEW: {}", path.display());
        }
    }
}
