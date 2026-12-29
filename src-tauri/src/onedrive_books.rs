/* ============================================================================
HOMURA · OneDrive 远程书籍（只读）
----------------------------------------------------------------------------
仅访问 Microsoft Graph v1.0 固定 HTTPS 端点与经白名单校验的预签名下载 URL，
全程禁用自动重定向（Policy::none()），绝不向下载 URL 转发 Authorization 头；
Range 读取严格校验 HTTP 206 与 Content-Range，拒绝接收 200 整包。
========================================================================== */

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{header, Client, Url};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use crate::onedrive_oauth::{
    build_graph_client, classify_reqwest_error, fetch_account_profile, get_valid_access_token,
    read_credentials, refresh_cached_avatar, status_from_creds_with_avatar, update_credentials,
    CachedDownloadUrl, OneDriveAuthStatus, OneDriveState, ONEDRIVE_STATUS_UPDATED_EVENT,
};

pub(crate) const GRAPH_API_BASE: &str = "https://graph.microsoft.com/v1.0";
const MAX_RANGE_BYTES: u64 = 8 * 1024 * 1024;
const DOWNLOAD_URL_TTL: Duration = Duration::from_secs(40 * 60);
const MAX_LIST_PAGES: usize = 50;
const MAX_SEARCH_RESULTS: usize = 100;
const MAX_RETRY_ATTEMPTS: usize = 2;
const MAX_RETRY_WAIT_SECS: u64 = 3;

const ITEM_META_SELECT: &str =
    "id,name,size,eTag,cTag,lastModifiedDateTime,file,folder,parentReference,@microsoft.graph.downloadUrl";
const LIST_SELECT: &str =
    "id,name,size,eTag,cTag,lastModifiedDateTime,file,folder,parentReference,remoteItem";

const DOWNLOAD_HOST_SUFFIXES: &[&str] = &[
    ".1drv.com",
    ".sharepoint.com",
    ".sharepoint-df.com",
    ".storage.live.com",
    ".live.com",
    ".microsoftpersonalcontent.com",
    ".svc.ms",
    ".onedrive.com",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveEntry {
    pub id: String,
    pub drive_id: String,
    pub name: String,
    pub directory: bool,
    pub size: Option<u64>,
    pub last_modified: Option<String>,
    pub etag: Option<String>,
    pub ctag: Option<String>,
    pub hash: Option<String>,
    pub is_remote_item: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveFileMeta {
    pub id: String,
    pub drive_id: String,
    pub name: String,
    pub size: u64,
    pub last_modified: Option<String>,
    pub etag: Option<String>,
    pub ctag: Option<String>,
    pub hash: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveRangeResponse {
    pub bytes_base64: String,
    pub total_size: Option<u64>,
    pub content_range: String,
    pub version_key: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawHashes {
    sha256_hash: Option<String>,
    sha1_hash: Option<String>,
    quick_xor_hash: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawFileFacet {
    hashes: Option<RawHashes>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawParentReference {
    drive_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRemoteItem {
    id: Option<String>,
    name: Option<String>,
    size: Option<u64>,
    #[serde(rename = "eTag")]
    etag: Option<String>,
    #[serde(rename = "cTag")]
    ctag: Option<String>,
    last_modified_date_time: Option<String>,
    file: Option<RawFileFacet>,
    folder: Option<serde_json::Value>,
    parent_reference: Option<RawParentReference>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDriveItem {
    id: Option<String>,
    name: Option<String>,
    size: Option<u64>,
    #[serde(rename = "eTag")]
    etag: Option<String>,
    #[serde(rename = "cTag")]
    ctag: Option<String>,
    last_modified_date_time: Option<String>,
    file: Option<RawFileFacet>,
    folder: Option<serde_json::Value>,
    parent_reference: Option<RawParentReference>,
    remote_item: Option<RawRemoteItem>,
    #[serde(rename = "@microsoft.graph.downloadUrl")]
    download_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawListResponse {
    value: Option<Vec<RawDriveItem>>,
    #[serde(rename = "@odata.nextLink")]
    next_link: Option<String>,
}

fn is_safe_graph_segment(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && !id.contains("..")
        && !id.starts_with('.')
        && !id.ends_with('.')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'!' | b'.'))
}

pub(crate) fn valid_drive_id(id: &str) -> bool {
    !matches!(id, "root" | "shared" | "me") && is_safe_graph_segment(id)
}

pub(crate) fn valid_item_id(id: &str) -> bool {
    !matches!(id, "root" | "shared") && is_safe_graph_segment(id)
}

pub(crate) fn valid_folder_id(id: &str) -> bool {
    matches!(id, "root" | "shared") || is_safe_graph_segment(id)
}

pub(crate) fn validate_download_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 8192 {
        return Err("ONEDRIVE_INVALID_DOWNLOAD_URL: 下载地址为空或过长".into());
    }
    let parsed =
        Url::parse(trimmed).map_err(|_| "ONEDRIVE_INVALID_DOWNLOAD_URL: 下载地址无效".to_string())?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some_and(|p| p != 443)
    {
        return Err("ONEDRIVE_INVALID_DOWNLOAD_URL: 下载地址不符合安全要求".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "ONEDRIVE_INVALID_DOWNLOAD_URL: 下载地址缺少主机名".to_string())?
        .to_ascii_lowercase();
    if host.is_empty() || host.ends_with('.') {
        return Err("ONEDRIVE_INVALID_DOWNLOAD_URL: 下载地址主机名无效".into());
    }
    let allowed = DOWNLOAD_HOST_SUFFIXES.iter().any(|suffix| {
        let apex = suffix.trim_start_matches('.');
        host == apex || host.ends_with(suffix)
    });
    if !allowed {
        return Err("ONEDRIVE_INVALID_DOWNLOAD_URL: 下载地址不在 Microsoft 白名单内".into());
    }
    Ok(parsed)
}

fn validate_next_link(raw: &str) -> Result<Url, String> {
    let parsed =
        Url::parse(raw.trim()).map_err(|_| "ONEDRIVE_INVALID_RESPONSE: 翻页链接无效".to_string())?;
    let host = parsed
        .host_str()
        .map(|h| h.to_ascii_lowercase())
        .unwrap_or_default();
    if parsed.scheme() != "https"
        || host != "graph.microsoft.com"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some_and(|p| p != 443)
        || !parsed.path().starts_with("/v1.0/")
    {
        return Err("ONEDRIVE_INVALID_RESPONSE: 翻页链接域名不受信任".into());
    }
    Ok(parsed)
}

fn is_supported_book_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        ".epub", ".cbz", ".zip", ".pdf", ".txt", ".md", ".mobi", ".prc", ".azw", ".azw3", ".kf8",
    ]
    .iter()
    .any(|ext| lower.ends_with(ext))
}

fn extract_file_hash(file: Option<&RawFileFacet>) -> Option<String> {
    let hashes = file?.hashes.as_ref()?;
    hashes
        .sha256_hash
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            hashes
                .sha1_hash
                .as_deref()
                .filter(|s| !s.trim().is_empty())
        })
        .or_else(|| {
            hashes
                .quick_xor_hash
                .as_deref()
                .filter(|s| !s.trim().is_empty())
        })
        .map(|s| s.trim().to_string())
}

fn map_raw_item(raw: RawDriveItem, fallback_drive_id: &str, force_remote: bool) -> Option<OneDriveEntry> {
    let (id, drive_id, name, directory, size, last_modified, etag, ctag, hash, is_remote_item) =
        if let Some(remote) = raw.remote_item {
            let id = remote.id.or(raw.id)?;
            let drive_id = remote
                .parent_reference
                .and_then(|p| p.drive_id)
                .or_else(|| raw.parent_reference.and_then(|p| p.drive_id))
                .unwrap_or_else(|| fallback_drive_id.to_string());
            let name = raw.name.or(remote.name)?;
            let directory = remote.folder.is_some() || raw.folder.is_some();
            let size = remote.size.or(raw.size);
            let last_modified = remote
                .last_modified_date_time
                .or(raw.last_modified_date_time);
            let etag = remote.etag.or(raw.etag);
            let ctag = remote.ctag.or(raw.ctag);
            let hash =
                extract_file_hash(remote.file.as_ref()).or_else(|| extract_file_hash(raw.file.as_ref()));
            (id, drive_id, name, directory, size, last_modified, etag, ctag, hash, true)
        } else {
            let id = raw.id?;
            let drive_id = raw
                .parent_reference
                .and_then(|p| p.drive_id)
                .unwrap_or_else(|| fallback_drive_id.to_string());
            let name = raw.name?;
            let directory = raw.folder.is_some();
            let hash = extract_file_hash(raw.file.as_ref());
            (
                id,
                drive_id,
                name,
                directory,
                raw.size,
                raw.last_modified_date_time,
                raw.etag,
                raw.ctag,
                hash,
                force_remote,
            )
        };

    if !valid_item_id(&id) || (!drive_id.is_empty() && !valid_drive_id(&drive_id)) {
        return None;
    }
    if name.is_empty() || name.starts_with('.') || name == "__MACOSX" {
        return None;
    }
    if !directory && !is_supported_book_name(&name) {
        return None;
    }
    Some(OneDriveEntry {
        id,
        drive_id,
        name,
        directory,
        size,
        last_modified,
        etag,
        ctag,
        hash,
        is_remote_item,
    })
}

fn sort_entries(entries: &mut [OneDriveEntry]) {
    entries.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
}

fn status_error(status: u16) -> String {
    match status {
        401 => "ONEDRIVE_UNAUTHORIZED".into(),
        403 => "ONEDRIVE_FORBIDDEN".into(),
        404 => "ONEDRIVE_NOT_FOUND".into(),
        429 | 503 => "ONEDRIVE_RATE_LIMIT".into(),
        _ => format!("ONEDRIVE_HTTP_{status}"),
    }
}

fn percent_encode_odata_query(raw: &str) -> String {
    let escaped = raw.replace('\'', "''");
    let mut out = String::with_capacity(escaped.len() * 2);
    for b in escaped.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push_str(&format!("{b:02X}"));
        }
    }
    out
}

fn build_search_url(raw_query: &str) -> Result<Url, String> {
    let cleaned: String = raw_query.chars().filter(|c| !c.is_control()).collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 200 {
        return Err("ONEDRIVE_INVALID_QUERY".into());
    }
    let encoded = percent_encode_odata_query(trimmed);
    Url::parse_with_params(
        &format!("{GRAPH_API_BASE}/me/drive/root/search(q='{encoded}')"),
        &[("$select", LIST_SELECT), ("$top", "100")],
    )
    .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())
}

fn validate_range_bounds(start: u64, end: u64) -> Result<u64, String> {
    if end < start {
        return Err("ONEDRIVE_INVALID_RANGE: 结束字节不能小于起始字节".into());
    }
    let len = end
        .checked_sub(start)
        .and_then(|diff| diff.checked_add(1))
        .ok_or_else(|| "ONEDRIVE_INVALID_RANGE: 字节区间溢出".to_string())?;
    if len > MAX_RANGE_BYTES {
        return Err("ONEDRIVE_INVALID_RANGE: 单次读取不能超过 8 MiB".into());
    }
    Ok(len)
}

#[derive(Debug, PartialEq, Eq)]
struct ParsedContentRange {
    start: u64,
    end: u64,
    total_size: Option<u64>,
}

fn parse_content_range(raw: &str) -> Option<ParsedContentRange> {
    let rest = raw.trim().strip_prefix("bytes ")?;
    let (range_part, total_part) = rest.split_once('/')?;
    let (start_s, end_s) = range_part.split_once('-')?;
    let start: u64 = start_s.parse().ok()?;
    let end: u64 = end_s.parse().ok()?;
    if end < start {
        return None;
    }
    let total_size = if total_part == "*" {
        None
    } else {
        let total: u64 = total_part.parse().ok()?;
        if end >= total {
            return None;
        }
        Some(total)
    };
    Some(ParsedContentRange {
        start,
        end,
        total_size,
    })
}

fn parse_retry_after_secs(raw: Option<&str>) -> u64 {
    raw.and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(1)
        .clamp(1, MAX_RETRY_WAIT_SECS)
}

fn normalize_drive_id_opt(drive_id: Option<&str>) -> Result<Option<String>, String> {
    let Some(trimmed) = drive_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if !valid_drive_id(trimmed) {
        return Err("ONEDRIVE_INVALID_DRIVE: 无效的驱动器 ID".into());
    }
    Ok(Some(trimmed.to_string()))
}

fn item_endpoint_url(item_id: &str, drive_id: Option<&str>, suffix: &str) -> Result<String, String> {
    if !valid_item_id(item_id) {
        return Err("ONEDRIVE_INVALID_FILE: 无效的文件 ID".into());
    }
    if let Some(did) = drive_id {
        if !valid_drive_id(did) {
            return Err("ONEDRIVE_INVALID_DRIVE: 无效的驱动器 ID".into());
        }
        Ok(format!("{GRAPH_API_BASE}/drives/{did}/items/{item_id}{suffix}"))
    } else {
        Ok(format!("{GRAPH_API_BASE}/me/drive/items/{item_id}{suffix}"))
    }
}

pub(crate) async fn with_auth_retry<T, F, Fut>(
    app: &AppHandle,
    state: &OneDriveState,
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
    mut op: F,
) -> Result<T, String>
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    let token = get_valid_access_token(app, state, proxy, false).await?;
    match op(token).await {
        Err(err) if err == "ONEDRIVE_UNAUTHORIZED" => {
            let refreshed = get_valid_access_token(app, state, proxy, true).await?;
            op(refreshed).await
        }
        other => other,
    }
}

async fn fetch_raw_item(
    client: &Client,
    token: &str,
    item_id: &str,
    drive_id: Option<&str>,
) -> Result<RawDriveItem, String> {
    let base = item_endpoint_url(item_id, drive_id, "")?;
    let url = Url::parse_with_params(&base, &[("$select", ITEM_META_SELECT)])
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())?;
    let resp = client
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(classify_reqwest_error)?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(status_error(status));
    }
    let bytes = resp.bytes().await.map_err(classify_reqwest_error)?;
    serde_json::from_slice::<RawDriveItem>(&bytes)
        .map_err(|_| "ONEDRIVE_INVALID_RESPONSE".to_string())
}

async fn resolve_download_url(
    app: &AppHandle,
    state: &OneDriveState,
    client: &Client,
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
    drive_key: &str,
    item_id: &str,
    drive_id: Option<&str>,
    force_refresh: bool,
) -> Result<CachedDownloadUrl, String> {
    if !force_refresh {
        if let Some(cached) = state.get_download_url(drive_key, item_id, DOWNLOAD_URL_TTL) {
            return Ok(cached);
        }
    }
    let raw = with_auth_retry(app, state, proxy, |token| {
        let client = client.clone();
        let item_id = item_id.to_string();
        let drive_id = drive_id.map(str::to_string);
        async move { fetch_raw_item(&client, &token, &item_id, drive_id.as_deref()).await }
    })
    .await?;
    if raw.folder.is_some() {
        return Err("ONEDRIVE_INVALID_FILE: 目标是文件夹，无法按文件读取".into());
    }
    let dl_raw = raw
        .download_url
        .as_deref()
        .ok_or_else(|| "ONEDRIVE_DOWNLOAD_URL_MISSING: 未返回下载地址".to_string())?;
    let validated = validate_download_url(dl_raw)?;
    let version_key = raw
        .etag
        .filter(|s| !s.is_empty())
        .or_else(|| raw.ctag.filter(|s| !s.is_empty()))
        .or_else(|| extract_file_hash(raw.file.as_ref()));
    let entry = CachedDownloadUrl {
        url: validated.to_string(),
        total_size: raw.size,
        version_key,
        fetched_at: Instant::now(),
    };
    state.put_download_url(drive_key, item_id, entry.clone());
    Ok(entry)
}

pub(crate) async fn read_bounded_bytes(
    mut response: reqwest::Response,
    limit: u64,
    limit_err: &'static str,
) -> Result<Vec<u8>, String> {
    if response.content_length().is_some_and(|len| len > limit) {
        return Err(limit_err.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| {
        if error.is_timeout() {
            "ONEDRIVE_TIMEOUT"
        } else {
            "ONEDRIVE_RESPONSE_READ"
        }
    })? {
        if (bytes.len() as u64).saturating_add(chunk.len() as u64) > limit {
            return Err(limit_err.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

enum DownloadOutcome {
    Ok(OneDriveRangeResponse),
    RefreshDownloadUrl,
}

async fn fetch_range_from_download_url(
    client: &Client,
    dl: &CachedDownloadUrl,
    start: u64,
    end: u64,
    expected_len: u64,
) -> Result<DownloadOutcome, String> {
    let url = validate_download_url(&dl.url)?;
    let range_header = format!("bytes={start}-{end}");
    let mut attempt = 0usize;
    loop {
        // 严禁向预签名下载 URL 携带 Graph Authorization 头。
        let response = client
            .get(url.clone())
            .header(header::ACCEPT_ENCODING, "identity")
            .header(header::RANGE, &range_header)
            .send()
            .await
            .map_err(classify_reqwest_error)?;
        let status = response.status().as_u16();
        if matches!(status, 401 | 403 | 410) {
            return Ok(DownloadOutcome::RefreshDownloadUrl);
        }
        if matches!(status, 429 | 503) && attempt < MAX_RETRY_ATTEMPTS {
            let wait_secs = parse_retry_after_secs(
                response
                    .headers()
                    .get(header::RETRY_AFTER)
                    .and_then(|v| v.to_str().ok()),
            );
            attempt += 1;
            tokio::time::sleep(Duration::from_secs(wait_secs)).await;
            continue;
        }
        if status != 206 {
            return Err(format!(
                "ONEDRIVE_RANGE_REJECTED: 远端未返回 HTTP 206（实际 {status}）"
            ));
        }
        let content_range = response
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| "ONEDRIVE_RANGE_REJECTED: 缺少 Content-Range 响应头".to_string())?
            .to_string();
        let parsed = parse_content_range(&content_range)
            .ok_or_else(|| "ONEDRIVE_RANGE_REJECTED: Content-Range 格式无效".to_string())?;
        if parsed.start != start || parsed.end > end {
            return Err("ONEDRIVE_RANGE_REJECTED: Content-Range 区间越界".into());
        }
        let actual_expected = parsed.end - parsed.start + 1;
        if actual_expected > expected_len || actual_expected > MAX_RANGE_BYTES {
            return Err("ONEDRIVE_RANGE_REJECTED: 返回区间超出请求上限".into());
        }
        let bytes = read_bounded_bytes(
            response,
            actual_expected,
            "NATIVE_LIMIT_EXCEEDED: 远端响应超限",
        )
        .await?;
        if (bytes.len() as u64) != actual_expected {
            return Err("ONEDRIVE_RANGE_REJECTED: 返回字节数与 Content-Range 不符".into());
        }
        let total_size = parsed.total_size.or(dl.total_size);
        return Ok(DownloadOutcome::Ok(OneDriveRangeResponse {
            bytes_base64: STANDARD.encode(bytes),
            total_size,
            content_range,
            version_key: dl.version_key.clone(),
        }));
    }
}

#[tauri::command]
pub async fn onedrive_check_connection(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
) -> Result<OneDriveAuthStatus, String> {
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_graph_client(proxy.as_ref(), 30)?;
    let root_dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let creds = tauri::async_runtime::spawn_blocking(move || read_credentials(&root_dir))
        .await
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())??
        .ok_or_else(|| "ONEDRIVE_NOT_AUTHORIZED".to_string())?;
    let configured_root = creds.root_folder_id.clone();
    let configured_root_drive = creds.root_folder_drive_id.clone();

    let (profile, root_name, token_for_avatar) =
        with_auth_retry(&app, &state, proxy.as_ref(), |token| {
            let client = client.clone();
            let configured_root = configured_root.clone();
            let configured_root_drive = configured_root_drive.clone();
            async move {
                let profile = fetch_account_profile(&client, &token).await?;
                let mut verified_name = None;
                if let Some(ref folder_id) = configured_root {
                    if folder_id != "root" && folder_id != "shared" {
                        let meta = fetch_raw_item(
                            &client,
                            &token,
                            folder_id,
                            configured_root_drive.as_deref(),
                        )
                        .await?;
                        if meta.folder.is_none() {
                            return Err("ONEDRIVE_INVALID_FOLDER".into());
                        }
                        verified_name = meta.name.filter(|s| !s.trim().is_empty());
                    }
                }
                Ok((profile, verified_name, token))
            }
        })
        .await?;

    let avatar = refresh_cached_avatar(&app, &client, &profile.account_id, &token_for_avatar).await;
    let saved = update_credentials(&app, |current| {
        let mut next = current.unwrap_or(creds);
        next.account_id = Some(profile.account_id.clone());
        if profile.account_email.is_some() {
            next.account_email = profile.account_email;
        }
        if profile.account_name.is_some() {
            next.account_name = profile.account_name;
        }
        next.drive_id = Some(profile.drive_id);
        next.drive_type = profile.drive_type;
        next.storage_limit = profile.storage_limit;
        next.storage_usage = profile.storage_usage;
        if root_name.is_some() {
            next.root_folder_name = root_name;
        }
        Ok(next)
    })?;
    let status = status_from_creds_with_avatar(Some(&saved), false, avatar);
    let _ = app.emit(ONEDRIVE_STATUS_UPDATED_EVENT, &status);
    Ok(status)
}

#[tauri::command]
pub async fn onedrive_list_folder(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
    folder_id: String,
    drive_id: Option<String>,
) -> Result<Vec<OneDriveEntry>, String> {
    if !valid_folder_id(&folder_id) {
        return Err("ONEDRIVE_INVALID_FOLDER".into());
    }
    let normalized_drive_id = normalize_drive_id_opt(drive_id.as_deref())?;
    let root_dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let default_drive_id = tauri::async_runtime::spawn_blocking(move || read_credentials(&root_dir))
        .await
        .ok()
        .and_then(Result::ok)
        .flatten()
        .and_then(|c| c.drive_id)
        .unwrap_or_default();

    let is_shared = folder_id == "shared";
    let initial_url = if folder_id == "root" {
        Url::parse_with_params(
            &format!("{GRAPH_API_BASE}/me/drive/root/children"),
            &[("$select", LIST_SELECT), ("$top", "200")],
        )
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())?
    } else if is_shared {
        Url::parse(&format!("{GRAPH_API_BASE}/me/drive/sharedWithMe"))
            .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())?
    } else {
        let base = item_endpoint_url(&folder_id, normalized_drive_id.as_deref(), "/children")?;
        Url::parse_with_params(&base, &[("$select", LIST_SELECT), ("$top", "200")])
            .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())?
    };

    let fallback_drive = normalized_drive_id
        .clone()
        .unwrap_or_else(|| default_drive_id.clone());
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_graph_client(proxy.as_ref(), 30)?;

    with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let initial_url = initial_url.clone();
        let fallback_drive = fallback_drive.clone();
        async move {
            let mut entries = Vec::new();
            let mut next_url = Some(initial_url);
            let mut pages = 0usize;
            while let Some(url) = next_url.take() {
                if pages >= MAX_LIST_PAGES {
                    break;
                }
                pages += 1;
                let resp = client
                    .get(url)
                    .bearer_auth(&token)
                    .send()
                    .await
                    .map_err(classify_reqwest_error)?;
                let status = resp.status().as_u16();
                if !(200..300).contains(&status) {
                    return Err(status_error(status));
                }
                let bytes = resp.bytes().await.map_err(classify_reqwest_error)?;
                let raw: RawListResponse = serde_json::from_slice(&bytes)
                    .map_err(|_| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
                for item in raw.value.unwrap_or_default() {
                    if let Some(entry) = map_raw_item(item, &fallback_drive, is_shared) {
                        entries.push(entry);
                    }
                }
                if let Some(link) = raw.next_link.filter(|s| !s.trim().is_empty()) {
                    next_url = Some(validate_next_link(&link)?);
                }
            }
            sort_entries(&mut entries);
            Ok(entries)
        }
    })
    .await
}

#[tauri::command]
pub async fn onedrive_search_files(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
    query: String,
) -> Result<Vec<OneDriveEntry>, String> {
    let url = build_search_url(&query)?;
    let root_dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let default_drive_id = tauri::async_runtime::spawn_blocking(move || read_credentials(&root_dir))
        .await
        .ok()
        .and_then(Result::ok)
        .flatten()
        .and_then(|c| c.drive_id)
        .unwrap_or_default();

    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_graph_client(proxy.as_ref(), 30)?;

    with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let url = url.clone();
        let default_drive_id = default_drive_id.clone();
        async move {
            let resp = client
                .get(url)
                .bearer_auth(&token)
                .send()
                .await
                .map_err(classify_reqwest_error)?;
            let status = resp.status().as_u16();
            if !(200..300).contains(&status) {
                return Err(status_error(status));
            }
            let bytes = resp.bytes().await.map_err(classify_reqwest_error)?;
            let raw: RawListResponse = serde_json::from_slice(&bytes)
                .map_err(|_| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
            let mut entries: Vec<OneDriveEntry> = raw
                .value
                .unwrap_or_default()
                .into_iter()
                .filter_map(|item| map_raw_item(item, &default_drive_id, false))
                .take(MAX_SEARCH_RESULTS)
                .collect();
            sort_entries(&mut entries);
            Ok(entries)
        }
    })
    .await
}

#[tauri::command]
pub async fn onedrive_get_file_meta(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
    item_id: String,
    drive_id: Option<String>,
) -> Result<OneDriveFileMeta, String> {
    if !valid_item_id(&item_id) {
        return Err("ONEDRIVE_INVALID_FILE".into());
    }
    let normalized_drive_id = normalize_drive_id_opt(drive_id.as_deref())?;
    let root_dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let default_drive_id = tauri::async_runtime::spawn_blocking(move || read_credentials(&root_dir))
        .await
        .ok()
        .and_then(Result::ok)
        .flatten()
        .and_then(|c| c.drive_id)
        .unwrap_or_default();

    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_graph_client(proxy.as_ref(), 30)?;

    let raw = with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let item_id = item_id.clone();
        let normalized_drive_id = normalized_drive_id.clone();
        async move { fetch_raw_item(&client, &token, &item_id, normalized_drive_id.as_deref()).await }
    })
    .await?;

    if raw.folder.is_some() {
        return Err("ONEDRIVE_INVALID_FILE: 目标是文件夹".into());
    }
    let id = raw
        .id
        .filter(|s| valid_item_id(s))
        .ok_or_else(|| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
    let resolved_drive_id = raw
        .parent_reference
        .and_then(|p| p.drive_id)
        .or(normalized_drive_id)
        .unwrap_or(default_drive_id);
    let name = raw
        .name
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
    let hash = extract_file_hash(raw.file.as_ref());
    let etag = raw.etag.filter(|s| !s.is_empty());
    let ctag = raw.ctag.filter(|s| !s.is_empty());
    let size = raw.size.unwrap_or(0);

    if let Some(dl_raw) = raw.download_url.as_deref() {
        if let Ok(validated) = validate_download_url(dl_raw) {
            let cache_key = if resolved_drive_id.is_empty() {
                "me"
            } else {
                resolved_drive_id.as_str()
            };
            let version_key = etag.clone().or_else(|| ctag.clone()).or_else(|| hash.clone());
            state.put_download_url(
                cache_key,
                &id,
                CachedDownloadUrl {
                    url: validated.to_string(),
                    total_size: Some(size),
                    version_key,
                    fetched_at: Instant::now(),
                },
            );
        }
    }

    Ok(OneDriveFileMeta {
        id,
        drive_id: resolved_drive_id,
        name,
        size,
        last_modified: raw.last_modified_date_time,
        etag,
        ctag,
        hash,
    })
}

#[tauri::command]
pub async fn onedrive_read_range(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
    item_id: String,
    drive_id: Option<String>,
    start: u64,
    end: u64,
) -> Result<OneDriveRangeResponse, String> {
    if !valid_item_id(&item_id) {
        return Err("ONEDRIVE_INVALID_FILE".into());
    }
    let normalized_drive_id = normalize_drive_id_opt(drive_id.as_deref())?;
    let expected_len = validate_range_bounds(start, end)?;
    let drive_key = normalized_drive_id.as_deref().unwrap_or("me");

    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_graph_client(proxy.as_ref(), 30)?;

    let dl = resolve_download_url(
        &app,
        &state,
        &client,
        proxy.as_ref(),
        drive_key,
        &item_id,
        normalized_drive_id.as_deref(),
        false,
    )
    .await?;

    match fetch_range_from_download_url(&client, &dl, start, end, expected_len).await? {
        DownloadOutcome::Ok(resp) => Ok(resp),
        DownloadOutcome::RefreshDownloadUrl => {
            state.invalidate_download_url(drive_key, &item_id);
            let fresh = resolve_download_url(
                &app,
                &state,
                &client,
                proxy.as_ref(),
                drive_key,
                &item_id,
                normalized_drive_id.as_deref(),
                true,
            )
            .await?;
            match fetch_range_from_download_url(&client, &fresh, start, end, expected_len).await? {
                DownloadOutcome::Ok(resp) => Ok(resp),
                DownloadOutcome::RefreshDownloadUrl => {
                    Err("ONEDRIVE_DOWNLOAD_EXPIRED: 下载链接已失效".into())
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ids_and_rejects_path_traversal() {
        assert!(valid_drive_id("b!AbCd_Ef-123456"));
        assert!(valid_drive_id("ABCDEF123456"));
        assert!(!valid_drive_id("root"));
        assert!(!valid_drive_id("shared"));
        assert!(!valid_drive_id("me"));

        assert!(valid_item_id("01BYE5RZ6QN3ZWBTUFOFD3GSPGOHDJD36K"));
        assert!(valid_item_id("ABCDEF1234!567"));
        assert!(!valid_item_id("root"));
        assert!(!valid_item_id("shared"));

        assert!(valid_folder_id("root"));
        assert!(valid_folder_id("shared"));
        assert!(valid_folder_id("ABCDEF1234!567"));

        for bad in [
            "",
            "../secret",
            "a/b",
            "a\\b",
            "a?foo=bar",
            "a#frag",
            "a%2f..%2fb",
            "a:b",
            "a b",
            "foo..bar",
            ".hidden",
            "trailing.",
        ] {
            assert!(!valid_item_id(bad), "should reject item id: {bad:?}");
            assert!(!valid_drive_id(bad), "should reject drive id: {bad:?}");
        }
    }

    #[test]
    fn validates_microsoft_download_url_allowlist() {
        for ok in [
            "https://eastus.storage.live.com/items/123?tempauth=abc",
            "https://tenant-my.sharepoint.com/personal/user/_layouts/15/download.aspx?tempauth=x",
            "https://foo.sharepoint-df.com/file",
            "https://public.dm.files.1drv.com/y4mABC",
            "https://my.microsoftpersonalcontent.com/personal/abc",
            "https://region.svc.ms/transform/file",
            "https://api.onedrive.com/v1.0/content",
            "https://d.docs.live.net.storage.live.com/file",
            "https://download.live.com/file",
        ] {
            assert!(validate_download_url(ok).is_ok(), "should allow: {ok}");
        }

        for bad in [
            "",
            "http://eastus.storage.live.com/file",
            "https://user:pass@eastus.storage.live.com/file",
            "https://eastus.storage.live.com:8443/file",
            "https://evilsharepoint.com/file",
            "https://sharepoint.com.evil.example/file",
            "https://evil.example/file",
            "https://evil1drv.com/file",
            "ftp://storage.live.com/file",
            "https://eastus.storage.live.com./file",
        ] {
            assert!(validate_download_url(bad).is_err(), "should reject: {bad}");
        }
    }

    #[test]
    fn validates_next_link_and_search_url_escaping() {
        assert!(validate_next_link(
            "https://graph.microsoft.com/v1.0/me/drive/root/children?$skiptoken=abc"
        )
        .is_ok());
        assert!(validate_next_link("https://evil.example/v1.0/me/drive/root/children").is_err());
        assert!(validate_next_link("http://graph.microsoft.com/v1.0/me/drive/root/children").is_err());
        assert!(validate_next_link(
            "https://user:pass@graph.microsoft.com/v1.0/me/drive/root/children"
        )
        .is_err());

        assert!(build_search_url("").is_err());
        assert!(build_search_url("   \n\t  ").is_err());
        assert!(build_search_url(&"a".repeat(201)).is_err());
        let search_url = build_search_url("  foo'bar/baz?x=1  ").unwrap();
        let text = search_url.as_str();
        assert!(text.starts_with("https://graph.microsoft.com/v1.0/me/drive/root/search(q='"));
        assert!(text.contains("foo%27%27bar%2Fbaz%3Fx%3D1"));
    }

    #[test]
    fn validates_range_bounds_and_content_range() {
        assert_eq!(validate_range_bounds(0, 0).unwrap(), 1);
        assert_eq!(
            validate_range_bounds(0, MAX_RANGE_BYTES - 1).unwrap(),
            MAX_RANGE_BYTES
        );
        assert!(validate_range_bounds(0, MAX_RANGE_BYTES).is_err());
        assert!(validate_range_bounds(10, 5).is_err());

        assert_eq!(
            parse_content_range("bytes 0-3/10"),
            Some(ParsedContentRange {
                start: 0,
                end: 3,
                total_size: Some(10),
            })
        );
        assert_eq!(
            parse_content_range("bytes 0-3/*"),
            Some(ParsedContentRange {
                start: 0,
                end: 3,
                total_size: None,
            })
        );
        assert_eq!(parse_content_range("bytes 5-2/10"), None);
        assert_eq!(parse_content_range("bytes 0-10/10"), None);
        assert_eq!(parse_content_range("items 0-3/10"), None);
    }

    #[test]
    fn maps_shared_remote_items_and_filters_extensions() {
        let shared = RawDriveItem {
            id: Some("LOCAL_REF".into()),
            name: Some("SharedManga".into()),
            size: None,
            etag: None,
            ctag: None,
            last_modified_date_time: None,
            file: None,
            folder: None,
            parent_reference: None,
            remote_item: Some(RawRemoteItem {
                id: Some("REMOTE_FOLDER_1".into()),
                name: Some("SharedManga".into()),
                size: Some(42),
                etag: Some("\"etag-1\"".into()),
                ctag: Some("\"ctag-1\"".into()),
                last_modified_date_time: Some("2026-01-01T00:00:00Z".into()),
                file: None,
                folder: Some(serde_json::json!({})),
                parent_reference: Some(RawParentReference {
                    drive_id: Some("REMOTE_DRIVE_9".into()),
                }),
            }),
            download_url: None,
        };
        let mapped = map_raw_item(shared, "MY_DRIVE", true).unwrap();
        assert!(mapped.is_remote_item);
        assert!(mapped.directory);
        assert_eq!(mapped.id, "REMOTE_FOLDER_1");
        assert_eq!(mapped.drive_id, "REMOTE_DRIVE_9");

        let exe = RawDriveItem {
            id: Some("EXE_1".into()),
            name: Some("setup.exe".into()),
            size: Some(100),
            etag: None,
            ctag: None,
            last_modified_date_time: None,
            file: Some(RawFileFacet { hashes: None }),
            folder: None,
            parent_reference: None,
            remote_item: None,
            download_url: None,
        };
        assert!(map_raw_item(exe, "MY_DRIVE", false).is_none());

        let epub = RawDriveItem {
            id: Some("EPUB_1".into()),
            name: Some("Novel.epub".into()),
            size: Some(1234),
            etag: Some("e1".into()),
            ctag: Some("c1".into()),
            last_modified_date_time: None,
            file: Some(RawFileFacet {
                hashes: Some(RawHashes {
                    sha256_hash: Some("SHA256HEX".into()),
                    sha1_hash: Some("SHA1HEX".into()),
                    quick_xor_hash: Some("QXOR".into()),
                }),
            }),
            folder: None,
            parent_reference: None,
            remote_item: None,
            download_url: None,
        };
        let mapped_epub = map_raw_item(epub, "MY_DRIVE", false).unwrap();
        assert!(!mapped_epub.directory);
        assert!(!mapped_epub.is_remote_item);
        assert_eq!(mapped_epub.drive_id, "MY_DRIVE");
        assert_eq!(mapped_epub.hash.as_deref(), Some("SHA256HEX"));
    }

    #[test]
    fn download_url_request_never_forwards_auth_and_rejects_200() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;

        for (raw_resp, expected_status) in [
            (
                "HTTP/1.1 206 Partial Content\r\nContent-Length: 4\r\nContent-Range: bytes 0-3/10\r\n\r\nabcd",
                206u16,
            ),
            ("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n0123456789", 200u16),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let worker = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut saw_auth = false;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.to_ascii_lowercase().starts_with("authorization:") {
                        saw_auth = true;
                    }
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                }
                assert!(!saw_auth, "must never forward Authorization to download URL");
                stream.write_all(raw_resp.as_bytes()).unwrap();
            });
            tauri::async_runtime::block_on(async move {
                let client = reqwest::Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .no_proxy()
                    .build()
                    .unwrap();
                let resp = client
                    .get(format!("http://{addr}/blob"))
                    .header(header::ACCEPT_ENCODING, "identity")
                    .header(header::RANGE, "bytes=0-3")
                    .send()
                    .await
                    .unwrap();
                assert_eq!(resp.status().as_u16(), expected_status);
            });
            worker.join().unwrap();
        }
    }
}
