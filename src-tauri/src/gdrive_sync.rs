/* ============================================================================
HOMURA · Google Drive appDataFolder 元数据同步
----------------------------------------------------------------------------
仅读写应用私有 appDataFolder 空间内的固定文档 homura-sync-v1.json（上限 8 MiB），
访问 Google Drive v3 固定 HTTPS 端点并复用系统代理与凭据自动刷新；
冲突校验与多副本合并交由上层 CRDT 同步引擎协调完成。
========================================================================== */

use reqwest::{header, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::{AppHandle, Manager};

use crate::gdrive_books::{valid_drive_id, with_auth_retry};
use crate::gdrive_oauth::{
    build_google_client, classify_reqwest_error, generate_random_urlsafe,
    get_valid_access_token, read_credentials, update_credentials, GDriveState,
};

const SYNC_FILE_NAME: &str = "homura-sync-v1.json";
const MAX_SYNC_PAYLOAD_BYTES: usize = 8 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES: usize = 16 * 1024;
const DRIVE_FILES_API: &str = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_API: &str = "https://www.googleapis.com/upload/drive/v3/files";
const LIST_FIELDS: &str = "files(id,name,version,headRevisionId,size)";
const WRITE_FIELDS: &str = "id,version,headRevisionId";
const META_FIELDS: &str = "version,headRevisionId,trashed";
const PAYLOAD_LIMIT_ERROR: &str = "NATIVE_LIMIT_EXCEEDED: 同步文档超过 8 MiB 上限";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveSyncFile {
    pub id: String,
    pub version: Option<String>,
    pub head_revision_id: Option<String>,
    pub body: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveSyncReadResponse {
    pub files: Vec<GDriveSyncFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveSyncWriteResponse {
    pub id: String,
    pub version: Option<String>,
    pub head_revision_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSyncListItem {
    id: String,
    version: Option<String>,
    head_revision_id: Option<String>,
    size: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawSyncListResponse {
    files: Option<Vec<RawSyncListItem>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSyncFileMeta {
    version: Option<String>,
    head_revision_id: Option<String>,
    trashed: Option<bool>,
}

fn valid_sync_file_id(id: &str) -> bool {
    !matches!(id, "root" | "shared") && valid_drive_id(id)
}

fn check_payload_size(body: &str) -> Result<(), String> {
    if body.len() > MAX_SYNC_PAYLOAD_BYTES {
        return Err(PAYLOAD_LIMIT_ERROR.into());
    }
    Ok(())
}

fn is_insufficient_scope_error(status: u16, body: &str) -> bool {
    status == 403
        && (body.contains("insufficientPermissions")
            || body.contains("ACCESS_TOKEN_SCOPE_INSUFFICIENT"))
}

fn sync_status_error(status: u16, body: &str) -> String {
    if status == 401 {
        return "GDRIVE_UNAUTHORIZED".into();
    }
    if is_insufficient_scope_error(status, body) {
        return "GDRIVE_SCOPE_MISSING".into();
    }
    match status {
        403 => "GDRIVE_FORBIDDEN".into(),
        404 => "GDRIVE_NOT_FOUND".into(),
        429 | 503 => "GDRIVE_RATE_LIMIT".into(),
        _ => format!("GDRIVE_HTTP_{status}"),
    }
}

fn check_revision_conflict(
    expected: &str,
    head_revision_id: Option<&str>,
    version: Option<&str>,
    trashed: Option<bool>,
) -> Result<(), &'static str> {
    if trashed == Some(true) {
        return Err("GDRIVE_SYNC_CONFLICT");
    }
    let current = head_revision_id
        .filter(|s| !s.is_empty())
        .or_else(|| version.filter(|s| !s.is_empty()));
    if current != Some(expected) {
        return Err("GDRIVE_SYNC_CONFLICT");
    }
    Ok(())
}

fn build_multipart_body(boundary: &str, body: &str) -> Vec<u8> {
    let metadata = serde_json::json!({
        "name": SYNC_FILE_NAME,
        "parents": ["appDataFolder"],
    })
    .to_string();
    let mut out = Vec::with_capacity(metadata.len() + body.len() + boundary.len() * 3 + 192);
    out.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    out.extend_from_slice(b"Content-Type: application/json; charset=UTF-8\r\n\r\n");
    out.extend_from_slice(metadata.as_bytes());
    out.extend_from_slice(b"\r\n");
    out.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    out.extend_from_slice(b"Content-Type: application/json; charset=utf-8\r\n\r\n");
    out.extend_from_slice(body.as_bytes());
    out.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    out
}

fn choose_multipart_boundary(body: &str) -> Result<String, String> {
    for _ in 0..8 {
        let candidate = format!("homura_sync_{}", generate_random_urlsafe(18)?);
        if !body.contains(&candidate) {
            return Ok(candidate);
        }
    }
    Err("GDRIVE_REQUEST_FAILED".into())
}

async fn read_bounded_bytes(
    mut response: reqwest::Response,
    limit: usize,
    limit_err: &'static str,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(limit_err.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| {
        if error.is_timeout() {
            "GDRIVE_TIMEOUT"
        } else {
            "GDRIVE_RESPONSE_READ"
        }
    })? {
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Err(limit_err.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn response_error_text(mut response: reqwest::Response) -> String {
    let mut bytes = Vec::new();
    while let Ok(Some(chunk)) = response.chunk().await {
        let remaining = MAX_ERROR_BODY_BYTES.saturating_sub(bytes.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        bytes.extend_from_slice(&chunk[..take]);
        if bytes.len() >= MAX_ERROR_BODY_BYTES {
            break;
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

async fn mark_appdata_scope_if_needed(app: &AppHandle) {
    let Ok(root) = app.path().app_data_dir() else {
        return;
    };
    let app = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let already = read_credentials(&root)
            .ok()
            .flatten()
            .is_some_and(|c| c.has_appdata_scope);
        if already {
            return;
        }
        let _ = update_credentials(&app, |current| {
            let mut next = current.ok_or_else(|| "GDRIVE_NOT_AUTHORIZED".to_string())?;
            next.has_appdata_scope = true;
            Ok(next)
        });
    })
    .await;
}

#[tauri::command]
pub async fn gdrive_sync_read(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
) -> Result<GDriveSyncReadResponse, String> {
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_google_client(proxy.as_ref(), 30)?;
    let query = format!("name = '{SYNC_FILE_NAME}' and trashed = false");

    let result = with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let query = query.clone();
        async move {
            let list_url = Url::parse_with_params(
                DRIVE_FILES_API,
                &[
                    ("spaces", "appDataFolder"),
                    ("q", query.as_str()),
                    ("orderBy", "createdTime asc"),
                    ("pageSize", "20"),
                    ("fields", LIST_FIELDS),
                ],
            )
            .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
            let list_resp = client
                .get(list_url)
                .bearer_auth(&token)
                .send()
                .await
                .map_err(classify_reqwest_error)?;
            let status = list_resp.status().as_u16();
            if !(200..300).contains(&status) {
                let err_body = response_error_text(list_resp).await;
                return Err(sync_status_error(status, &err_body));
            }
            let list_bytes = list_resp.bytes().await.map_err(classify_reqwest_error)?;
            let raw: RawSyncListResponse = serde_json::from_slice(&list_bytes)
                .map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())?;

            let mut files = Vec::new();
            for item in raw.files.unwrap_or_default() {
                if !valid_sync_file_id(&item.id) {
                    return Err("GDRIVE_INVALID_RESPONSE".into());
                }
                if let Some(declared_size) = item.size.as_deref().and_then(|s| s.parse::<u64>().ok())
                {
                    if declared_size > MAX_SYNC_PAYLOAD_BYTES as u64 {
                        return Err(PAYLOAD_LIMIT_ERROR.into());
                    }
                }
                let media_url = Url::parse_with_params(
                    &format!("{DRIVE_FILES_API}/{}", item.id),
                    &[("alt", "media")],
                )
                .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
                let media_resp = client
                    .get(media_url)
                    .bearer_auth(&token)
                    .header(header::ACCEPT_ENCODING, "identity")
                    .send()
                    .await
                    .map_err(classify_reqwest_error)?;
                let media_status = media_resp.status().as_u16();
                if !(200..300).contains(&media_status) {
                    let err_body = response_error_text(media_resp).await;
                    return Err(sync_status_error(media_status, &err_body));
                }
                let bytes =
                    read_bounded_bytes(media_resp, MAX_SYNC_PAYLOAD_BYTES, PAYLOAD_LIMIT_ERROR)
                        .await?;
                let body =
                    String::from_utf8(bytes).map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())?;
                files.push(GDriveSyncFile {
                    id: item.id,
                    version: item.version,
                    head_revision_id: item.head_revision_id,
                    body,
                });
            }
            Ok(GDriveSyncReadResponse { files })
        }
    })
    .await?;

    mark_appdata_scope_if_needed(&app).await;
    Ok(result)
}

#[tauri::command]
pub async fn gdrive_sync_write(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    file_id: Option<String>,
    expected_revision: Option<String>,
    body: String,
    delete_duplicate_ids: Option<Vec<String>>,
) -> Result<GDriveSyncWriteResponse, String> {
    check_payload_size(&body)?;
    let normalized_file_id = match file_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => {
            if !valid_sync_file_id(id) {
                return Err("GDRIVE_INVALID_FILE".into());
            }
            Some(id.to_string())
        }
        None => None,
    };
    let normalized_expected = expected_revision
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let duplicate_ids: Vec<String> = match delete_duplicate_ids {
        Some(ids) => {
            let mut validated = Vec::with_capacity(ids.len());
            for raw_id in ids {
                let id = raw_id.trim();
                if !valid_sync_file_id(id) {
                    return Err("GDRIVE_INVALID_FILE".into());
                }
                validated.push(id.to_string());
            }
            validated
        }
        None => Vec::new(),
    };

    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_google_client(proxy.as_ref(), 30)?;

    let written = with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let file_id = normalized_file_id.clone();
        let expected_rev = normalized_expected.clone();
        let body = body.clone();
        async move {
            let response = if let Some(ref id) = file_id {
                if let Some(ref exp) = expected_rev {
                    let meta_url = Url::parse_with_params(
                        &format!("{DRIVE_FILES_API}/{id}"),
                        &[("fields", META_FIELDS)],
                    )
                    .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
                    let meta_resp = client
                        .get(meta_url)
                        .bearer_auth(&token)
                        .send()
                        .await
                        .map_err(classify_reqwest_error)?;
                    let meta_status = meta_resp.status().as_u16();
                    if !(200..300).contains(&meta_status) {
                        let err_body = response_error_text(meta_resp).await;
                        return Err(sync_status_error(meta_status, &err_body));
                    }
                    let meta_bytes = meta_resp.bytes().await.map_err(classify_reqwest_error)?;
                    let meta: RawSyncFileMeta = serde_json::from_slice(&meta_bytes)
                        .map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())?;
                    check_revision_conflict(
                        exp,
                        meta.head_revision_id.as_deref(),
                        meta.version.as_deref(),
                        meta.trashed,
                    )?;
                }
                let upload_url = Url::parse_with_params(
                    &format!("{DRIVE_UPLOAD_API}/{id}"),
                    &[("uploadType", "media"), ("fields", WRITE_FIELDS)],
                )
                .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
                client
                    .patch(upload_url)
                    .bearer_auth(&token)
                    .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
                    .body(body)
                    .send()
                    .await
                    .map_err(classify_reqwest_error)?
            } else {
                let boundary = choose_multipart_boundary(&body)?;
                let multipart_body = build_multipart_body(&boundary, &body);
                let upload_url = Url::parse_with_params(
                    DRIVE_UPLOAD_API,
                    &[("uploadType", "multipart"), ("fields", WRITE_FIELDS)],
                )
                .map_err(|_| "GDRIVE_REQUEST_FAILED".to_string())?;
                client
                    .post(upload_url)
                    .bearer_auth(&token)
                    .header(
                        header::CONTENT_TYPE,
                        format!("multipart/related; boundary={boundary}"),
                    )
                    .body(multipart_body)
                    .send()
                    .await
                    .map_err(classify_reqwest_error)?
            };

            let status = response.status().as_u16();
            if !(200..300).contains(&status) {
                let err_body = response_error_text(response).await;
                return Err(sync_status_error(status, &err_body));
            }
            let resp_bytes = response.bytes().await.map_err(classify_reqwest_error)?;
            let parsed: GDriveSyncWriteResponse = serde_json::from_slice(&resp_bytes)
                .map_err(|_| "GDRIVE_INVALID_RESPONSE".to_string())?;
            if !valid_sync_file_id(&parsed.id) {
                return Err("GDRIVE_INVALID_RESPONSE".into());
            }
            Ok(parsed)
        }
    })
    .await?;

    mark_appdata_scope_if_needed(&app).await;

    if !duplicate_ids.is_empty() {
        if let Ok(token) = get_valid_access_token(&app, &state, proxy.as_ref(), false).await {
            let mut seen = HashSet::new();
            for dup_id in duplicate_ids {
                if dup_id == written.id || !seen.insert(dup_id.clone()) {
                    continue;
                }
                if let Ok(delete_url) = Url::parse(&format!("{DRIVE_FILES_API}/{dup_id}")) {
                    let _ = client.delete(delete_url).bearer_auth(&token).send().await;
                }
            }
        }
    }

    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_multipart_body_for_appdata_sync() {
        let payload = r#"{"schemaVersion":1,"records":[]}"#;
        let boundary = "homura_sync_test_boundary";
        let bytes = build_multipart_body(boundary, payload);
        let text = String::from_utf8(bytes).unwrap();
        let expected = format!(
            "--{boundary}\r\n\
Content-Type: application/json; charset=UTF-8\r\n\r\n\
{{\"name\":\"homura-sync-v1.json\",\"parents\":[\"appDataFolder\"]}}\r\n\
--{boundary}\r\n\
Content-Type: application/json; charset=utf-8\r\n\r\n\
{payload}\r\n\
--{boundary}--\r\n"
        );
        assert_eq!(text, expected);
    }

    #[test]
    fn checks_revision_conflict_and_scope_errors() {
        assert_eq!(
            check_revision_conflict("rev_1", Some("rev_1"), Some("v2"), Some(false)),
            Ok(())
        );
        assert_eq!(
            check_revision_conflict("v2", None, Some("v2"), Some(false)),
            Ok(())
        );
        assert_eq!(
            check_revision_conflict("rev_1", Some("rev_2"), Some("v2"), Some(false)),
            Err("GDRIVE_SYNC_CONFLICT")
        );
        assert_eq!(
            check_revision_conflict("rev_1", Some("rev_1"), Some("v2"), Some(true)),
            Err("GDRIVE_SYNC_CONFLICT")
        );
        assert_eq!(
            check_revision_conflict("rev_1", None, None, Some(false)),
            Err("GDRIVE_SYNC_CONFLICT")
        );
        assert_eq!(
            check_revision_conflict("v2", Some(""), Some("v2"), None),
            Ok(())
        );

        assert_eq!(
            sync_status_error(403, r#"{"error":{"errors":[{"reason":"insufficientPermissions"}]}}"#),
            "GDRIVE_SCOPE_MISSING"
        );
        assert_eq!(
            sync_status_error(403, r#"{"error":{"details":[{"reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}"#),
            "GDRIVE_SCOPE_MISSING"
        );
        assert_eq!(sync_status_error(403, "forbidden"), "GDRIVE_FORBIDDEN");
        assert_eq!(sync_status_error(401, ""), "GDRIVE_UNAUTHORIZED");
        assert_eq!(sync_status_error(404, ""), "GDRIVE_NOT_FOUND");
    }

    #[test]
    fn enforces_8mib_payload_cap_and_sync_file_id_validation() {
        let exact = "a".repeat(MAX_SYNC_PAYLOAD_BYTES);
        assert!(check_payload_size(&exact).is_ok());
        let over = "a".repeat(MAX_SYNC_PAYLOAD_BYTES + 1);
        assert_eq!(check_payload_size(&over).unwrap_err(), PAYLOAD_LIMIT_ERROR);

        assert!(valid_sync_file_id("1AbCdEf_09-xyz"));
        assert!(!valid_sync_file_id("root"));
        assert!(!valid_sync_file_id("shared"));
        assert!(!valid_sync_file_id(""));
        assert!(!valid_sync_file_id("../escape"));
    }
}
