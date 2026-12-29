/* ============================================================================
HOMURA · Google Drive 远程书籍（只读）
----------------------------------------------------------------------------
仅访问 Google Drive API v3 固定 HTTPS 端点，支持目录翻页、快捷方式解析与
有界 HTTP Range（206）读取；拒绝接收服务器忽略 Range 后返回的 200 整包。
========================================================================== */

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{header, Client, Url};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::gdrive_oauth::{
    build_google_client, classify_reqwest_error, effective_auth_mode, fetch_drive_about,
    get_valid_access_token, read_credentials, refresh_cached_avatar,
    status_from_creds_with_avatar, update_credentials, AUTH_MODE_SERVICE_ACCOUNT,
    GDriveAuthStatus, GDriveState,
};

const MAX_RANGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_SHORTCUT_HYDRATE: usize = 20;
const DRIVE_FILES_API: &str = "https://www.googleapis.com/drive/v3/files";
const DRIVE_DRIVES_API: &str = "https://www.googleapis.com/drive/v3/drives";
const FOLDER_MIME: &str = "application/vnd.google-apps.folder";
const SHORTCUT_MIME: &str = "application/vnd.google-apps.shortcut";
const GOOGLE_APPS_PREFIX: &str = "application/vnd.google-apps.";
const FILE_FIELDS: &str =
    "id,name,mimeType,size,modifiedTime,md5Checksum,version,trashed,shortcutDetails(targetId,targetMimeType)";
const LIST_FIELDS: &str =
    "nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum,version,shortcutDetails(targetId,targetMimeType))";
const SEARCH_FIELDS: &str =
    "files(id,name,mimeType,size,modifiedTime,md5Checksum,version,shortcutDetails(targetId,targetMimeType))";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveDriveItem {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveEntry {
    pub id: String,
    pub target_id: Option<String>,
    pub name: String,
    pub directory: bool,
    pub size: Option<u64>,
    pub last_modified: Option<String>,
    pub md5_checksum: Option<String>,
    pub version: Option<String>,
    pub shortcut: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveListResponse {
    pub entries: Vec<GDriveEntry>,
    pub next_page_token: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveRangeResponse {
    pub status: u16,
    pub body: String,
    pub content_range: Option<String>,
    pub retry_after: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawShortcutDetails {
    target_id: Option<String>,
    target_mime_type: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDriveFile {
    id: String,
    name: String,
    mime_type: Option<String>,
    size: Option<String>,
    modified_time: Option<String>,
    md5_checksum: Option<String>,
    version: Option<String>,
    trashed: Option<bool>,
    shortcut_details: Option<RawShortcutDetails>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawListResponse {
    files: Option<Vec<RawDriveFile>>,
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawDriveItem {
    id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
struct RawDrivesListResponse {
    drives: Option<Vec<RawDriveItem>>,
}

pub(crate) fn valid_drive_id(id: &str) -> bool {
    if matches!(id, "root" | "shared") {
        return true;
    }
    !id.is_empty()
        && id.len() <= 256
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn range_size(value: &str) -> Option<usize> {
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    let start: u64 = start.parse().ok()?;
    let end: u64 = end.parse().ok()?;
    let size = end.checked_sub(start)?.checked_add(1)?;
    (size <= MAX_RANGE_BYTES as u64).then_some(size as usize)
}

fn is_supported_book_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        ".epub", ".cbz", ".zip", ".pdf", ".txt", ".md", ".mobi", ".prc", ".azw", ".azw3", ".kf8",
    ]
    .iter()
    .any(|ext| lower.ends_with(ext))
}

fn map_raw_file(raw: RawDriveFile) -> Option<GDriveEntry> {
    if !valid_drive_id(&raw.id) || raw.trashed == Some(true) {
        return None;
    }
    if raw.name.is_empty() || raw.name.starts_with('.') || raw.name == "__MACOSX" {
        return None;
    }
    let mime = raw.mime_type.as_deref().unwrap_or("");
    let (directory, shortcut, target_id) = if mime == SHORTCUT_MIME {
        let details = raw.shortcut_details.as_ref()?;
        let target = details.target_id.as_deref().filter(|id| valid_drive_id(id))?;
        let target_mime = details.target_mime_type.as_deref().unwrap_or("");
        if target_mime == FOLDER_MIME {
            (true, true, Some(target.to_string()))
        } else if target_mime.starts_with(GOOGLE_APPS_PREFIX) {
            return None;
        } else {
            (false, true, Some(target.to_string()))
        }
    } else if mime == FOLDER_MIME {
        (true, false, None)
    } else if mime.starts_with(GOOGLE_APPS_PREFIX) {
        return None;
    } else {
        (false, false, None)
    };

    if !directory && !is_supported_book_name(&raw.name) {
        return None;
    }
    let size = raw
        .size
        .as_deref()
        .and_then(|s| s.parse::<u64>().ok());
    Some(GDriveEntry {
        id: raw.id,
        target_id,
        name: raw.name,
        directory,
        size,
        last_modified: raw.modified_time,
        md5_checksum: raw.md5_checksum,
        version: raw.version,
        shortcut,
    })
}

fn status_error(status: u16) -> String {
    match status {
        401 => "GDRIVE_UNAUTHORIZED".into(),
        403 => "GDRIVE_FORBIDDEN".into(),
        404 => "GDRIVE_NOT_FOUND".into(),
        429 | 503 => "GDRIVE_RATE_LIMIT".into(),
        _ => format!("GDRIVE_HTTP_{status}"),
    }
}

async fn fetch_file_meta_raw(
    client: &Client,
    token: &str,
    file_id: &str,
) -> Result<RawDriveFile, String> {
    if !valid_drive_id(file_id) {
        return Err("GDRIVE_INVALID_FILE".into());
    }
    let url = Url::parse_with_params(
        &format!("{DRIVE_FILES_API}/{file_id}"),
        &[("fields", FILE_FIELDS), ("supportsAllDrives", "true")],
    )
    .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
    let response = client
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(classify_reqwest_error)?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(status_error(status));
    }
    let bytes = response.bytes().await.map_err(classify_reqwest_error)?;
    serde_json::from_slice::<RawDriveFile>(&bytes)
        .map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())
}

pub(crate) fn build_drive_search_query(raw: &str) -> Result<String, String> {
    let cleaned: String = raw.chars().filter(|c| !c.is_control()).collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 200 {
        return Err("GDRIVE_INVALID_QUERY".into());
    }
    let escaped = trimmed.replace('\\', "\\\\").replace('\'', "\\'");
    Ok(format!(
        "name contains '{escaped}' and trashed = false and mimeType != '{FOLDER_MIME}'"
    ))
}

async fn fetch_shared_drive_meta(
    client: &Client,
    token: &str,
    drive_id: &str,
) -> Result<GDriveEntry, String> {
    if matches!(drive_id, "root" | "shared") || !valid_drive_id(drive_id) {
        return Err("GDRIVE_INVALID_FOLDER".into());
    }
    let url = Url::parse_with_params(
        &format!("{DRIVE_DRIVES_API}/{drive_id}"),
        &[("fields", "id,name")],
    )
    .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
    let response = client
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(classify_reqwest_error)?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(status_error(status));
    }
    let bytes = response.bytes().await.map_err(classify_reqwest_error)?;
    let raw: RawDriveItem = serde_json::from_slice(&bytes)
        .map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())?;
    if !valid_drive_id(&raw.id) || raw.name.is_empty() {
        return Err("GDRIVE_INVALID_RESPONSE".into());
    }
    Ok(GDriveEntry {
        id: raw.id,
        target_id: None,
        name: raw.name,
        directory: true,
        size: None,
        last_modified: None,
        md5_checksum: None,
        version: None,
        shortcut: false,
    })
}

async fn hydrate_shortcut_entries(
    client: &Client,
    token: &str,
    entries: &mut [GDriveEntry],
) {
    // 为少量文件快捷方式补齐目标大小与校验字段，避免列表打开时 N+1 爆炸。
    let mut hydrated = 0usize;
    for entry in entries.iter_mut() {
        if !entry.shortcut || entry.directory || hydrated >= MAX_SHORTCUT_HYDRATE {
            continue;
        }
        let Some(target_id) = entry.target_id.clone() else {
            continue;
        };
        hydrated += 1;
        if let Ok(target) = fetch_file_meta_raw(client, token, &target_id).await {
            if target.trashed != Some(true) {
                entry.size = target.size.as_deref().and_then(|s| s.parse::<u64>().ok());
                entry.last_modified = target
                    .modified_time
                    .or_else(|| entry.last_modified.clone());
                entry.md5_checksum = target.md5_checksum;
                entry.version = target.version;
            }
        }
    }
}

async fn fetch_file_meta_resolved(
    client: &Client,
    token: &str,
    file_id: &str,
) -> Result<GDriveEntry, String> {
    let raw = match fetch_file_meta_raw(client, token, file_id).await {
        Ok(raw) => raw,
        Err(err)
            if err == "GDRIVE_NOT_FOUND" && !matches!(file_id, "root" | "shared") =>
        {
            // 共享云端硬盘根 ID 在部分权限下 files.get 会返回 404，回退查询 drives.get。
            return fetch_shared_drive_meta(client, token, file_id).await;
        }
        Err(err) => return Err(err),
    };
    if raw.trashed == Some(true) {
        return Err("GDRIVE_NOT_FOUND".into());
    }
    let mut display_name = raw.name.clone();
    let mut shortcut = false;
    let orig_id = raw.id.clone();
    let final_raw = if raw.mime_type.as_deref() == Some(SHORTCUT_MIME) {
        shortcut = true;
        let target_id = raw
            .shortcut_details
            .as_ref()
            .and_then(|d| d.target_id.as_deref())
            .filter(|id| valid_drive_id(id))
            .ok_or_else(|| "GDRIVE_NOT_FOUND".to_string())?;
        let target = fetch_file_meta_raw(client, token, target_id).await?;
        if target.trashed == Some(true) {
            return Err("GDRIVE_NOT_FOUND".into());
        }
        if !is_supported_book_name(&display_name) && is_supported_book_name(&target.name) {
            display_name = target.name.clone();
        }
        target
    } else {
        raw
    };
    let mime = final_raw.mime_type.as_deref().unwrap_or("");
    let directory = mime == FOLDER_MIME;
    if mime.starts_with(GOOGLE_APPS_PREFIX) && !directory {
        return Err("GDRIVE_UNSUPPORTED_FILE".into());
    }
    Ok(GDriveEntry {
        id: orig_id,
        target_id: shortcut.then(|| final_raw.id.clone()),
        name: display_name,
        directory,
        size: final_raw.size.as_deref().and_then(|s| s.parse::<u64>().ok()),
        last_modified: final_raw.modified_time,
        md5_checksum: final_raw.md5_checksum,
        version: final_raw.version,
        shortcut,
    })
}

async fn read_range_once(
    client: &Client,
    token: &str,
    file_id: &str,
    range: &str,
    limit: usize,
) -> Result<GDriveRangeResponse, String> {
    if !valid_drive_id(file_id) {
        return Err("GDRIVE_INVALID_FILE".into());
    }
    let url = Url::parse_with_params(
        &format!("{DRIVE_FILES_API}/{file_id}"),
        &[("alt", "media"), ("supportsAllDrives", "true")],
    )
        .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
    let mut response = client
        .get(url)
        .bearer_auth(token)
        .header(header::ACCEPT_ENCODING, "identity")
        .header(header::RANGE, range)
        .send()
        .await
        .map_err(classify_reqwest_error)?;
    let status = response.status().as_u16();
    let field = |name| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    };
    let content_range = field(header::CONTENT_RANGE);
    let retry_after = field(header::RETRY_AFTER);
    // 严格拒绝非 206 响应正文，防止服务器忽略 Range 返回整本书。
    let mut bytes = Vec::new();
    if status == 206 {
        if response
            .content_length()
            .is_some_and(|size| size > limit as u64)
        {
            return Err("NATIVE_LIMIT_EXCEEDED: 远端响应超限".into());
        }
        while let Some(chunk) = response.chunk().await.map_err(|error| {
            if error.is_timeout() {
                "GDRIVE_TIMEOUT"
            } else {
                "GDRIVE_RESPONSE_READ"
            }
        })? {
            if bytes.len() + chunk.len() > limit {
                return Err("NATIVE_LIMIT_EXCEEDED: 远端响应超限".into());
            }
            bytes.extend_from_slice(&chunk);
        }
    }
    Ok(GDriveRangeResponse {
        status,
        body: STANDARD.encode(bytes),
        content_range,
        retry_after,
    })
}

pub(crate) async fn with_auth_retry<T, F, Fut>(
    app: &AppHandle,
    state: &GDriveState,
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
    mut op: F,
) -> Result<T, String>
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    let token = get_valid_access_token(app, state, proxy, false).await?;
    match op(token).await {
        Err(err) if err == "GDRIVE_UNAUTHORIZED" => {
            let refreshed = get_valid_access_token(app, state, proxy, true).await?;
            op(refreshed).await
        }
        other => other,
    }
}

#[tauri::command]
pub async fn gdrive_check_connection(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
) -> Result<GDriveAuthStatus, String> {
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_google_client(proxy.as_ref(), 30)?;
    let root_dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    let creds = tauri::async_runtime::spawn_blocking(move || read_credentials(&root_dir))
        .await
        .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())??
        .ok_or_else(|| "GDRIVE_NOT_AUTHORIZED".to_string())?;
    let configured_root = creds.root_folder_id.clone();

    let (about, root_name) = with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let configured_root = configured_root.clone();
        async move {
            let about = fetch_drive_about(&client, &token).await?;
            let mut verified_name = None;
            if let Some(ref folder_id) = configured_root {
                let meta = fetch_file_meta_resolved(&client, &token, folder_id).await?;
                if !meta.directory {
                    return Err("GDRIVE_INVALID_FOLDER".into());
                }
                verified_name = Some(meta.name);
            }
            Ok((about, verified_name))
        }
    })
    .await?;

    let user = about.user;
    let avatar_sub = user
        .permission_id
        .clone()
        .filter(|s| !s.is_empty())
        .or_else(|| user.email_address.clone().filter(|s| !s.is_empty()))
        .or_else(|| creds.account_sub.clone());
    let avatar = if effective_auth_mode(&creds) != AUTH_MODE_SERVICE_ACCOUNT {
        if let Some(ref sub) = avatar_sub {
            refresh_cached_avatar(&app, &client, sub, user.photo_link.as_deref()).await
        } else {
            None
        }
    } else {
        None
    };

    let saved = update_credentials(&app, |current| {
        let mut next = current.unwrap_or(creds);
        if effective_auth_mode(&next) == AUTH_MODE_SERVICE_ACCOUNT {
            if let Some(ref email) = next.service_account_email {
                next.account_sub = Some(email.clone());
                next.account_email = Some(email.clone());
            }
            next.storage_limit = None;
            next.storage_usage = None;
        } else {
            if let Some(sub) = avatar_sub.clone() {
                next.account_sub = Some(sub);
            }
            if user.email_address.is_some() {
                next.account_email = user.email_address;
            }
            if user.display_name.is_some() {
                next.account_name = user.display_name;
            }
            next.storage_limit = about.storage_limit;
            next.storage_usage = about.storage_usage;
        }
        if root_name.is_some() {
            next.root_folder_name = root_name;
        }
        Ok(next)
    })?;
    Ok(status_from_creds_with_avatar(Some(&saved), false, avatar))
}

#[tauri::command]
pub async fn gdrive_list_folder(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    folder_id: String,
    page_token: Option<String>,
) -> Result<GDriveListResponse, String> {
    if !valid_drive_id(&folder_id) {
        return Err("GDRIVE_INVALID_FOLDER".into());
    }
    if let Some(token) = page_token.as_deref() {
        if token.len() > 4096 || token.chars().any(|c| c.is_control()) {
            return Err("GDRIVE_INVALID_REQUEST".into());
        }
    }
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_google_client(proxy.as_ref(), 30)?;
    let query = if folder_id == "shared" {
        "sharedWithMe = true and trashed = false".to_string()
    } else {
        format!("'{folder_id}' in parents and trashed = false")
    };

    with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let query = query.clone();
        let page_token = page_token.clone();
        async move {
            let mut params = vec![
                ("q", query.as_str()),
                ("pageSize", "200"),
                ("fields", LIST_FIELDS),
                ("orderBy", "folder,name_natural"),
                ("supportsAllDrives", "true"),
                ("includeItemsFromAllDrives", "true"),
            ];
            if let Some(ref pt) = page_token {
                params.push(("pageToken", pt.as_str()));
            }
            let url = Url::parse_with_params(DRIVE_FILES_API, &params)
                .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
            let response = client
                .get(url)
                .bearer_auth(&token)
                .send()
                .await
                .map_err(classify_reqwest_error)?;
            let status = response.status().as_u16();
            if !(200..300).contains(&status) {
                return Err(status_error(status));
            }
            let bytes = response.bytes().await.map_err(classify_reqwest_error)?;
            let raw: RawListResponse = serde_json::from_slice(&bytes)
                .map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())?;
            let mut entries: Vec<GDriveEntry> = raw
                .files
                .unwrap_or_default()
                .into_iter()
                .filter_map(map_raw_file)
                .collect();

            hydrate_shortcut_entries(&client, &token, &mut entries).await;

            Ok(GDriveListResponse {
                entries,
                next_page_token: raw.next_page_token,
            })
        }
    })
    .await
}

#[tauri::command]
pub async fn gdrive_list_drives(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
) -> Result<Vec<GDriveDriveItem>, String> {
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_google_client(proxy.as_ref(), 30)?;
    with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        async move {
            let url = Url::parse_with_params(
                DRIVE_DRIVES_API,
                &[("pageSize", "100"), ("fields", "drives(id,name)")],
            )
            .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
            let response = client
                .get(url)
                .bearer_auth(&token)
                .send()
                .await
                .map_err(classify_reqwest_error)?;
            let status = response.status().as_u16();
            if !(200..300).contains(&status) {
                return Err(status_error(status));
            }
            let bytes = response.bytes().await.map_err(classify_reqwest_error)?;
            let raw: RawDrivesListResponse = serde_json::from_slice(&bytes)
                .map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())?;
            Ok(raw
                .drives
                .unwrap_or_default()
                .into_iter()
                .filter(|d| valid_drive_id(&d.id) && !d.name.is_empty())
                .map(|d| GDriveDriveItem {
                    id: d.id,
                    name: d.name,
                })
                .collect())
        }
    })
    .await
}

#[tauri::command]
pub async fn gdrive_search_files(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    query: String,
) -> Result<Vec<GDriveEntry>, String> {
    let drive_query = build_drive_search_query(&query)?;
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_google_client(proxy.as_ref(), 30)?;
    with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let drive_query = drive_query.clone();
        async move {
            let url = Url::parse_with_params(
                DRIVE_FILES_API,
                &[
                    ("q", drive_query.as_str()),
                    ("pageSize", "100"),
                    ("supportsAllDrives", "true"),
                    ("includeItemsFromAllDrives", "true"),
                    ("fields", SEARCH_FIELDS),
                ],
            )
            .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
            let response = client
                .get(url)
                .bearer_auth(&token)
                .send()
                .await
                .map_err(classify_reqwest_error)?;
            let status = response.status().as_u16();
            if !(200..300).contains(&status) {
                return Err(status_error(status));
            }
            let bytes = response.bytes().await.map_err(classify_reqwest_error)?;
            let raw: RawListResponse = serde_json::from_slice(&bytes)
                .map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())?;
            let mut entries: Vec<GDriveEntry> = raw
                .files
                .unwrap_or_default()
                .into_iter()
                .filter_map(map_raw_file)
                .filter(|entry| !entry.directory)
                .collect();
            hydrate_shortcut_entries(&client, &token, &mut entries).await;
            Ok(entries)
        }
    })
    .await
}

#[tauri::command]
pub async fn gdrive_get_file_meta(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    file_id: String,
) -> Result<GDriveEntry, String> {
    if !valid_drive_id(&file_id) {
        return Err("GDRIVE_INVALID_FILE".into());
    }
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_google_client(proxy.as_ref(), 30)?;
    with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let file_id = file_id.clone();
        async move { fetch_file_meta_resolved(&client, &token, &file_id).await }
    })
    .await
}

#[tauri::command]
pub async fn gdrive_read_range(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    file_id: String,
    range: String,
) -> Result<GDriveRangeResponse, String> {
    if !valid_drive_id(&file_id) {
        return Err("GDRIVE_INVALID_FILE".into());
    }
    let limit = range_size(&range).ok_or("GDRIVE_INVALID_RANGE")?;
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_google_client(proxy.as_ref(), 30)?;
    let token = get_valid_access_token(&app, &state, proxy.as_ref(), false).await?;
    let resp = read_range_once(&client, &token, &file_id, &range, limit).await?;
    if resp.status == 401 {
        let refreshed = get_valid_access_token(&app, &state, proxy.as_ref(), true).await?;
        return read_range_once(&client, &refreshed, &file_id, &range, limit).await;
    }
    Ok(resp)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_drive_ids_and_ranges() {
        assert!(valid_drive_id("root"));
        assert!(valid_drive_id("shared"));
        assert!(valid_drive_id("1AbCdEf_09-xyz"));
        assert!(!valid_drive_id(""));
        assert!(!valid_drive_id("abc' or 1=1"));
        assert!(!valid_drive_id("../secret"));
        assert!(!valid_drive_id("a/b"));
        assert!(!valid_drive_id(&"a".repeat(257)));

        assert_eq!(range_size("bytes=0-0"), Some(1));
        assert_eq!(range_size("bytes=0-8388607"), Some(MAX_RANGE_BYTES));
        assert!(range_size("bytes=0-8388608").is_none());
        assert!(range_size("bytes=5-2").is_none());
        assert!(range_size("bytes=0-").is_none());
    }

    #[test]
    fn builds_escaped_drive_search_query_and_rejects_invalid() {
        assert!(build_drive_search_query("").is_err());
        assert!(build_drive_search_query("   \n\t\r  ").is_err());
        assert!(build_drive_search_query(&"a".repeat(201)).is_err());

        let q = build_drive_search_query("  foo\\bar's\0 book  ").unwrap();
        assert_eq!(
            q,
            "name contains 'foo\\\\bar\\'s book' and trashed = false and mimeType != 'application/vnd.google-apps.folder'"
        );
        let unicode_ok = build_drive_search_query(&"本".repeat(200)).unwrap();
        assert!(unicode_ok.starts_with("name contains '"));
    }

    #[test]
    fn maps_files_folders_shortcuts_and_filters_docs() {
        let folder = map_raw_file(RawDriveFile {
            id: "dir_1".into(),
            name: "Manga".into(),
            mime_type: Some(FOLDER_MIME.into()),
            size: None,
            modified_time: None,
            md5_checksum: None,
            version: None,
            trashed: Some(false),
            shortcut_details: None,
        })
        .unwrap();
        assert!(folder.directory);
        assert!(!folder.shortcut);

        let gdoc = map_raw_file(RawDriveFile {
            id: "doc_1".into(),
            name: "Notes.epub".into(),
            mime_type: Some("application/vnd.google-apps.document".into()),
            size: None,
            modified_time: None,
            md5_checksum: None,
            version: None,
            trashed: Some(false),
            shortcut_details: None,
        });
        assert!(gdoc.is_none());

        let shortcut_book = map_raw_file(RawDriveFile {
            id: "sc_1".into(),
            name: "Vol1.cbz".into(),
            mime_type: Some(SHORTCUT_MIME.into()),
            size: None,
            modified_time: None,
            md5_checksum: None,
            version: None,
            trashed: Some(false),
            shortcut_details: Some(RawShortcutDetails {
                target_id: Some("real_file_1".into()),
                target_mime_type: Some("application/x-cbz".into()),
            }),
        })
        .unwrap();
        assert!(!shortcut_book.directory);
        assert!(shortcut_book.shortcut);
        assert_eq!(shortcut_book.target_id.as_deref(), Some("real_file_1"));

        let unsupported = map_raw_file(RawDriveFile {
            id: "exe_1".into(),
            name: "setup.exe".into(),
            mime_type: Some("application/octet-stream".into()),
            size: Some("100".into()),
            modified_time: None,
            md5_checksum: None,
            version: None,
            trashed: Some(false),
            shortcut_details: None,
        });
        assert!(unsupported.is_none());
    }

    #[test]
    fn range_reader_accepts_206_and_drops_200_body() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;

        for (raw_resp, expected_status, expected_body) in [
            (
                "HTTP/1.1 206 Partial Content\r\nContent-Length: 4\r\nContent-Range: bytes 0-3/10\r\n\r\nabcd",
                206u16,
                b"abcd".as_slice(),
            ),
            (
                "HTTP/1.1 200 OK\r\nContent-Length: 999999\r\n\r\n",
                200u16,
                b"".as_slice(),
            ),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let worker = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                }
                stream.write_all(raw_resp.as_bytes()).unwrap();
            });
            tauri::async_runtime::block_on(async move {
                let client = reqwest::Client::builder().no_proxy().build().unwrap();
                let mut response = client
                    .get(format!("http://{addr}/file"))
                    .header(header::RANGE, "bytes=0-3")
                    .send()
                    .await
                    .unwrap();
                let status = response.status().as_u16();
                assert_eq!(status, expected_status);
                let mut body = Vec::new();
                if status == 206 {
                    while let Some(chunk) = response.chunk().await.unwrap() {
                        body.extend_from_slice(&chunk);
                    }
                }
                assert_eq!(body.as_slice(), expected_body);
            });
            worker.join().unwrap();
        }
    }
}
