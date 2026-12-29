/* ============================================================================
HOMURA · OneDrive 应用空间（approot）元数据同步
----------------------------------------------------------------------------
仅面向个人版 OneDrive 账号读写 /me/drive/special/approot:/homura-sync-v1.json
（上限 8 MiB），工作/学校账号与缺少 Files.ReadWrite.AppFolder 权限时显式拒绝；
写入采用 If-Match / If-None-Match 乐观并发控制，409/412 统一映射为冲突错误。
========================================================================== */

use reqwest::header;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, Manager};

use crate::onedrive_books::{
    read_bounded_bytes, validate_download_url, with_auth_retry, GRAPH_API_BASE,
};
use crate::onedrive_oauth::{
    build_graph_client, classify_reqwest_error, read_credentials, OneDriveState,
    StoredOneDriveCredentials, BUSINESS_APPDATA_UNSUPPORTED_ERR,
};

const MAX_SYNC_PAYLOAD_BYTES: usize = 8 * 1024 * 1024;
const PAYLOAD_LIMIT_ERROR: &str = "NATIVE_LIMIT_EXCEEDED: 同步文档超过 8 MiB 上限";
const APPFOLDER_SCOPE_REQUIRED_ERR: &str =
    "ONEDRIVE_APPFOLDER_SCOPE_REQUIRED: 开启同步需要补充 OneDrive 应用空间权限";
const SYNC_CONFLICT_ERR: &str = "ONEDRIVE_SYNC_CONFLICT: 远端同步文档已更新";
const SYNC_SELECT: &str = "id,size,eTag,@microsoft.graph.downloadUrl";

const APPROOT_ITEM_URL: &str = "/me/drive/special/approot:/homura-sync-v1.json";
const APPROOT_CONTENT_PUT_URL: &str = "/me/drive/special/approot:/homura-sync-v1.json:/content";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveSyncReadResponse {
    pub exists: bool,
    pub body: Option<String>,
    pub etag: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveSyncWriteResponse {
    pub etag: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawSyncMeta {
    size: Option<u64>,
    #[serde(rename = "eTag")]
    etag: Option<String>,
    #[serde(rename = "@microsoft.graph.downloadUrl")]
    download_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawSyncWriteItem {
    #[serde(rename = "eTag")]
    etag: Option<String>,
}

fn check_payload_size(body: &str) -> Result<(), String> {
    if body.len() > MAX_SYNC_PAYLOAD_BYTES {
        return Err(PAYLOAD_LIMIT_ERROR.into());
    }
    Ok(())
}

fn ensure_sync_allowed_for_creds(creds: Option<&StoredOneDriveCredentials>) -> Result<(), String> {
    let creds = creds.ok_or_else(|| "ONEDRIVE_NOT_AUTHORIZED".to_string())?;
    if creds.refresh_token.as_deref().is_none_or(|t| t.is_empty()) {
        return Err("ONEDRIVE_NOT_AUTHORIZED".into());
    }
    if creds
        .drive_type
        .as_deref()
        .is_some_and(|t| t.eq_ignore_ascii_case("business"))
    {
        return Err(BUSINESS_APPDATA_UNSUPPORTED_ERR.into());
    }
    if !creds.has_app_folder_scope {
        return Err(APPFOLDER_SCOPE_REQUIRED_ERR.into());
    }
    Ok(())
}

fn ensure_sync_allowed(root: &Path) -> Result<(), String> {
    let creds = read_credentials(root)?;
    ensure_sync_allowed_for_creds(creds.as_ref())
}

fn sync_write_condition_header(
    expected_etag: Option<&str>,
) -> Result<(header::HeaderName, String), String> {
    match expected_etag.map(str::trim).filter(|s| !s.is_empty()) {
        Some(tag) => {
            if tag.len() > 512 || tag.chars().any(|c| c.is_control()) {
                return Err("ONEDRIVE_INVALID_ETAG".into());
            }
            Ok((header::IF_MATCH, tag.to_string()))
        }
        None => Ok((header::IF_NONE_MATCH, "*".to_string())),
    }
}

fn map_sync_write_status(status: u16) -> String {
    match status {
        401 => "ONEDRIVE_UNAUTHORIZED".into(),
        403 => APPFOLDER_SCOPE_REQUIRED_ERR.into(),
        409 | 412 => SYNC_CONFLICT_ERR.into(),
        429 | 503 => "ONEDRIVE_RATE_LIMIT".into(),
        _ => format!("ONEDRIVE_HTTP_{status}"),
    }
}

fn extract_etag(json_body: &[u8], header_etag: Option<&str>) -> Option<String> {
    serde_json::from_slice::<RawSyncWriteItem>(json_body)
        .ok()
        .and_then(|item| item.etag)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            header_etag
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
}

#[tauri::command]
pub async fn onedrive_sync_read(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
) -> Result<OneDriveSyncReadResponse, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    tauri::async_runtime::spawn_blocking(move || ensure_sync_allowed(&root))
        .await
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())??;

    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_graph_client(proxy.as_ref(), 30)?;

    with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        async move {
            let meta_url = reqwest::Url::parse_with_params(
                &format!("{GRAPH_API_BASE}{APPROOT_ITEM_URL}"),
                &[("$select", SYNC_SELECT)],
            )
            .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())?;
            let meta_resp = client
                .get(meta_url)
                .bearer_auth(&token)
                .send()
                .await
                .map_err(classify_reqwest_error)?;
            let status = meta_resp.status().as_u16();
            if status == 404 {
                return Ok(OneDriveSyncReadResponse {
                    exists: false,
                    body: None,
                    etag: None,
                });
            }
            if status == 401 {
                return Err("ONEDRIVE_UNAUTHORIZED".into());
            }
            if status == 403 {
                return Err(APPFOLDER_SCOPE_REQUIRED_ERR.into());
            }
            if status == 429 || status == 503 {
                return Err("ONEDRIVE_RATE_LIMIT".into());
            }
            if !(200..300).contains(&status) {
                return Err(format!("ONEDRIVE_HTTP_{status}"));
            }
            let meta_bytes = meta_resp.bytes().await.map_err(classify_reqwest_error)?;
            let meta: RawSyncMeta = serde_json::from_slice(&meta_bytes)
                .map_err(|_| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
            if meta
                .size
                .is_some_and(|size| size > MAX_SYNC_PAYLOAD_BYTES as u64)
            {
                return Err(PAYLOAD_LIMIT_ERROR.into());
            }
            let dl_raw = meta
                .download_url
                .as_deref()
                .ok_or_else(|| "ONEDRIVE_DOWNLOAD_URL_MISSING: 未返回下载地址".to_string())?;
            let dl_url = validate_download_url(dl_raw)?;
            // 严禁向预签名下载 URL 发送 Authorization 头。
            let content_resp = client
                .get(dl_url)
                .header(header::ACCEPT_ENCODING, "identity")
                .send()
                .await
                .map_err(classify_reqwest_error)?;
            let content_status = content_resp.status().as_u16();
            if content_status == 404 {
                return Ok(OneDriveSyncReadResponse {
                    exists: false,
                    body: None,
                    etag: None,
                });
            }
            if !(200..300).contains(&content_status) {
                return Err(format!("ONEDRIVE_HTTP_{content_status}"));
            }
            let bytes = read_bounded_bytes(
                content_resp,
                MAX_SYNC_PAYLOAD_BYTES as u64,
                PAYLOAD_LIMIT_ERROR,
            )
            .await?;
            let body =
                String::from_utf8(bytes).map_err(|_| "ONEDRIVE_INVALID_RESPONSE".to_string())?;
            Ok(OneDriveSyncReadResponse {
                exists: true,
                body: Some(body),
                etag: meta
                    .etag
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
            })
        }
    })
    .await
}

#[tauri::command]
pub async fn onedrive_sync_write(
    app: AppHandle,
    state: tauri::State<'_, OneDriveState>,
    body: String,
    expected_etag: Option<String>,
) -> Result<OneDriveSyncWriteResponse, String> {
    check_payload_size(&body)?;
    let (cond_header, cond_value) = sync_write_condition_header(expected_etag.as_deref())?;

    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "NATIVE_UNAVAILABLE: AppData 不可用".to_string())?;
    tauri::async_runtime::spawn_blocking(move || ensure_sync_allowed(&root))
        .await
        .map_err(|_| "ONEDRIVE_REQUEST_FAILED".to_string())??;

    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    let client = build_graph_client(proxy.as_ref(), 30)?;

    with_auth_retry(&app, &state, proxy.as_ref(), |token| {
        let client = client.clone();
        let body = body.clone();
        let cond_header = cond_header.clone();
        let cond_value = cond_value.clone();
        async move {
            let resp = client
                .put(format!("{GRAPH_API_BASE}{APPROOT_CONTENT_PUT_URL}"))
                .bearer_auth(&token)
                .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
                .header(cond_header, cond_value)
                .body(body)
                .send()
                .await
                .map_err(classify_reqwest_error)?;
            let status = resp.status().as_u16();
            if !(200..300).contains(&status) {
                return Err(map_sync_write_status(status));
            }
            let header_etag = resp
                .headers()
                .get(header::ETAG)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let resp_bytes = resp.bytes().await.unwrap_or_default();
            let etag = extract_etag(&resp_bytes, header_etag.as_deref());
            Ok(OneDriveSyncWriteResponse { etag })
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guards_business_account_and_missing_app_folder_scope() {
        assert_eq!(
            ensure_sync_allowed_for_creds(None).unwrap_err(),
            "ONEDRIVE_NOT_AUTHORIZED"
        );

        let business = StoredOneDriveCredentials {
            client_id: "cid".into(),
            refresh_token: Some("rt".into()),
            drive_type: Some("business".into()),
            has_app_folder_scope: true,
            ..Default::default()
        };
        assert_eq!(
            ensure_sync_allowed_for_creds(Some(&business)).unwrap_err(),
            BUSINESS_APPDATA_UNSUPPORTED_ERR
        );

        let business_case = StoredOneDriveCredentials {
            drive_type: Some("Business".into()),
            ..business
        };
        assert_eq!(
            ensure_sync_allowed_for_creds(Some(&business_case)).unwrap_err(),
            BUSINESS_APPDATA_UNSUPPORTED_ERR
        );

        let personal_no_scope = StoredOneDriveCredentials {
            client_id: "cid".into(),
            refresh_token: Some("rt".into()),
            drive_type: Some("personal".into()),
            has_app_folder_scope: false,
            ..Default::default()
        };
        assert_eq!(
            ensure_sync_allowed_for_creds(Some(&personal_no_scope)).unwrap_err(),
            APPFOLDER_SCOPE_REQUIRED_ERR
        );

        let personal_ok = StoredOneDriveCredentials {
            has_app_folder_scope: true,
            ..personal_no_scope
        };
        assert!(ensure_sync_allowed_for_creds(Some(&personal_ok)).is_ok());
    }

    #[test]
    fn builds_conditional_etag_headers_and_maps_conflicts() {
        let (h_none, v_none) = sync_write_condition_header(None).unwrap();
        assert_eq!(h_none, header::IF_NONE_MATCH);
        assert_eq!(v_none, "*");

        let (h_empty, v_empty) = sync_write_condition_header(Some("   ")).unwrap();
        assert_eq!(h_empty, header::IF_NONE_MATCH);
        assert_eq!(v_empty, "*");

        let (h_match, v_match) = sync_write_condition_header(Some("\"etag-v1\"")).unwrap();
        assert_eq!(h_match, header::IF_MATCH);
        assert_eq!(v_match, "\"etag-v1\"");

        assert!(sync_write_condition_header(Some("bad\r\nheader")).is_err());

        assert_eq!(map_sync_write_status(409), SYNC_CONFLICT_ERR);
        assert_eq!(map_sync_write_status(412), SYNC_CONFLICT_ERR);
        assert_eq!(map_sync_write_status(403), APPFOLDER_SCOPE_REQUIRED_ERR);
        assert_eq!(map_sync_write_status(401), "ONEDRIVE_UNAUTHORIZED");
        assert_eq!(map_sync_write_status(429), "ONEDRIVE_RATE_LIMIT");
    }

    #[test]
    fn extracts_etag_from_json_or_header_and_enforces_size_limit() {
        assert_eq!(
            extract_etag(br#"{"eTag":"\"json-etag\""}"#, Some("\"hdr-etag\"")).as_deref(),
            Some("\"json-etag\"")
        );
        assert_eq!(
            extract_etag(br#"{}"#, Some("\"hdr-etag\"")).as_deref(),
            Some("\"hdr-etag\"")
        );
        assert_eq!(extract_etag(br#"invalid"#, None), None);

        let exact = "a".repeat(MAX_SYNC_PAYLOAD_BYTES);
        assert!(check_payload_size(&exact).is_ok());
        let over = "a".repeat(MAX_SYNC_PAYLOAD_BYTES + 1);
        assert_eq!(check_payload_size(&over).unwrap_err(), PAYLOAD_LIMIT_ERROR);
    }
}
