/* ============================================================================
   HOMURA · 桌面端无缝重启更新（macOS / Windows）
   ----------------------------------------------------------------------------
   基于 tauri-plugin-updater 实现下载、Ed25519 签名验证、原地替换与重启拉起。
   Linux（deb/rpm）与 Android（APK）不启用此插件，调用时返回 UNSUPPORTED_PLATFORM
   以便前端与原生命令权限表在全平台保持一致。
   ========================================================================== */

use std::sync::Mutex;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{AppHandle, State};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::{Emitter, Manager};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri_plugin_updater::{Update, UpdaterExt};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tokio::sync::Notify;

#[cfg(any(target_os = "macos", target_os = "windows"))]
const PROGRESS_EVENT: &str = "desktop-updater-progress";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const EMIT_INTERVAL: Duration = Duration::from_millis(100);
const DOWNLOAD_ID_MAX_LEN: usize = 80;

#[derive(Default)]
pub struct DesktopUpdaterState {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    available: Mutex<Option<Update>>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    active_cancel: Mutex<Option<(String, Arc<Notify>)>>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    installing: AtomicBool,
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    _unsupported: Mutex<()>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterCommandError {
    code: String,
    message: String,
}

impl UpdaterCommandError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterCheckResult {
    available: bool,
    version: Option<String>,
    current_version: String,
    date: Option<String>,
    body: Option<String>,
    already_ready: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterDownloaded {
    download_id: String,
    version: String,
    size: u64,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdaterProgressPayload {
    download_id: String,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    fraction: Option<f64>,
}

fn command_error(code: &str, message: impl Into<String>) -> UpdaterCommandError {
    UpdaterCommandError::new(code, message)
}

fn validate_download_id(download_id: &str) -> Result<(), UpdaterCommandError> {
    let valid = !download_id.is_empty()
        && download_id.len() <= DOWNLOAD_ID_MAX_LEN
        && download_id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'));
    if valid {
        Ok(())
    } else {
        Err(command_error("INVALID_DOWNLOAD", "更新下载标识无效。"))
    }
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows", test)), allow(dead_code))]
fn is_permission_or_readonly_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("permission denied")
        || lower.contains("permissiondenied")
        || lower.contains("read-only file system")
        || lower.contains("read-only filesystem")
        || lower.contains("readonlyfilesystem")
        || lower.contains("access is denied")
        || lower.contains("operation not permitted")
        || lower.contains("readonly")
        || lower.contains("os error 13")
        || lower.contains("os error 30")
        || lower.contains("os error 5")
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows", test)), allow(dead_code))]
fn is_signature_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("signature")
        || lower.contains("minisign")
        || lower.contains("invalid public key")
        || lower.contains("base64")
        || lower.contains("verification failed")
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows", test)), allow(dead_code))]
fn is_network_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("error sending request")
        || lower.contains("connect")
        || lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("dns")
        || lower.contains("network")
        || lower.contains("tls")
        || lower.contains("ssl")
        || lower.contains("reset")
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows", test)), allow(dead_code))]
fn classify_updater_error_message(message: &str, phase: &str) -> UpdaterCommandError {
    if phase == "install" {
        if is_permission_or_readonly_error(message) {
            return command_error(
                "INSTALL_PERMISSION_DENIED",
                "当前应用位置不可写入（例如直接从 DMG 或只读目录运行），请前往 GitHub 手动下载更新。",
            );
        }
        return command_error("INSTALL_FAILED", format!("无法完成更新安装：{message}"));
    }

    if is_signature_error(message) {
        return command_error(
            "SIGNATURE_INVALID",
            "更新包签名校验未通过，已停止安装。",
        );
    }

    let lower = message.to_ascii_lowercase();
    if lower.contains("status code")
        || lower.contains("404")
        || lower.contains("429")
        || lower.contains("500")
        || lower.contains("502")
        || lower.contains("503")
        || lower.contains("504")
    {
        return command_error("HTTP_ERROR", format!("GitHub 返回异常：{message}"));
    }

    if is_network_error(message) {
        return command_error("NETWORK", "无法连接更新服务器，请检查网络后重试。");
    }

    if phase == "download" {
        command_error("DOWNLOAD_FAILED", format!("下载更新失败：{message}"))
    } else {
        command_error("DOWNLOAD_FAILED", format!("检查更新失败：{message}"))
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn format_offset_date(date: &tauri_plugin_updater::Update) -> Option<String> {
    let value = date.date?;
    let (off_h, off_m, _) = value.offset().as_hms();
    let sign = if off_h < 0 || off_m < 0 { '-' } else { '+' };
    Some(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}{}{:02}:{:02}",
        value.year(),
        value.month() as u8,
        value.day(),
        value.hour(),
        value.minute(),
        value.second(),
        sign,
        off_h.unsigned_abs(),
        off_m.unsigned_abs()
    ))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn progress_payload(
    download_id: &str,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
) -> UpdaterProgressPayload {
    UpdaterProgressPayload {
        download_id: download_id.to_string(),
        downloaded_bytes,
        total_bytes,
        fraction: total_bytes
            .filter(|total| *total > 0)
            .map(|total| (downloaded_bytes as f64 / total as f64).clamp(0.0, 1.0)),
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn cleanup_before_restart(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        crate::window_state::save_current(&window);
    }
    app.state::<crate::gdrive_oauth::GDriveState>().stop_guide();
    app.state::<crate::dev_storybook::StorybookDevState>().cleanup();
    app.state::<crate::tts_local::TtsLocalState>().unload();
    app.state::<crate::tts_native::TtsNativeState>().stop_all();
}

#[tauri::command]
pub async fn updater_check(
    app: AppHandle,
    state: State<'_, DesktopUpdaterState>,
) -> Result<UpdaterCheckResult, UpdaterCommandError> {
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, state);
        Err(command_error(
            "UNSUPPORTED_PLATFORM",
            "当前平台不支持应用内重启更新。",
        ))
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let updater = app
            .updater()
            .map_err(|error| classify_updater_error_message(&error.to_string(), "check"))?;
        let update = updater
            .check()
            .await
            .map_err(|error| classify_updater_error_message(&error.to_string(), "check"))?;

        let Some(update) = update else {
            if let Ok(mut available) = state.available.lock() {
                *available = None;
            }
            if let Ok(mut ready) = state.ready.lock() {
                *ready = None;
            }
            return Ok(UpdaterCheckResult {
                available: false,
                version: None,
                current_version: app.package_info().version.to_string(),
                date: None,
                body: None,
                already_ready: false,
            });
        };

        let version = update.version.clone();
        let current_version = update.current_version.clone();
        let date = format_offset_date(&update);
        let body = update.body.clone();
        let mut already_ready = false;

        if let Ok(mut ready) = state.ready.lock() {
            if ready
                .as_ref()
                .is_some_and(|(ready_update, _)| ready_update.version == version)
            {
                already_ready = true;
            } else {
                *ready = None;
            }
        }
        if let Ok(mut available) = state.available.lock() {
            *available = Some(update);
        }

        Ok(UpdaterCheckResult {
            available: true,
            version: Some(version),
            current_version,
            date,
            body,
            already_ready,
        })
    }
}

#[tauri::command]
pub async fn updater_download(
    app: AppHandle,
    state: State<'_, DesktopUpdaterState>,
    download_id: String,
) -> Result<UpdaterDownloaded, UpdaterCommandError> {
    validate_download_id(&download_id)?;

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, state);
        Err(command_error(
            "UNSUPPORTED_PLATFORM",
            "当前平台不支持应用内重启更新。",
        ))
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let cancel_notify = Arc::new(Notify::new());
        {
            let mut active = state
                .active_cancel
                .lock()
                .map_err(|_| command_error("DOWNLOAD_FAILED", "下载状态不可用。"))?;
            if active.is_some() {
                return Err(command_error("DOWNLOAD_IN_PROGRESS", "已有更新正在下载。"));
            }
            *active = Some((download_id.clone(), cancel_notify.clone()));
        }

        let cleanup_cancel = |state: &State<'_, DesktopUpdaterState>, id: &str| {
            if let Ok(mut active) = state.active_cancel.lock() {
                if active.as_ref().is_some_and(|(active_id, _)| active_id == id) {
                    *active = None;
                }
            }
        };

        let cached_update = state
            .available
            .lock()
            .map_err(|_| {
                cleanup_cancel(&state, &download_id);
                command_error("DOWNLOAD_FAILED", "更新状态不可用。")
            })?
            .clone();

        let update = match cached_update {
            Some(update) => update,
            None => {
                let updater = match app.updater() {
                    Ok(updater) => updater,
                    Err(error) => {
                        cleanup_cancel(&state, &download_id);
                        return Err(classify_updater_error_message(&error.to_string(), "check"));
                    }
                };
                match updater.check().await {
                    Ok(Some(update)) => {
                        if let Ok(mut available) = state.available.lock() {
                            *available = Some(update.clone());
                        }
                        update
                    }
                    Ok(None) => {
                        cleanup_cancel(&state, &download_id);
                        return Err(command_error("NO_READY_UPDATE", "当前已是最新版本。"));
                    }
                    Err(error) => {
                        cleanup_cancel(&state, &download_id);
                        return Err(classify_updater_error_message(&error.to_string(), "check"));
                    }
                }
            }
        };

        if let Ok(ready) = state.ready.lock() {
            if let Some((ready_update, bytes)) = ready.as_ref() {
                if ready_update.version == update.version {
                    let size = bytes.len() as u64;
                    let version = ready_update.version.clone();
                    let _ = app.emit(
                        PROGRESS_EVENT,
                        progress_payload(&download_id, size, Some(size)),
                    );
                    cleanup_cancel(&state, &download_id);
                    return Ok(UpdaterDownloaded {
                        download_id,
                        version,
                        size,
                    });
                }
            }
        }

        let version = update.version.clone();
        let progress_app = app.clone();
        let progress_id = download_id.clone();
        let mut downloaded_bytes = 0_u64;
        let mut last_emit = Instant::now() - EMIT_INTERVAL;

        let download_result = tokio::select! {
            result = update.download(
                move |chunk_length, content_length| {
                    downloaded_bytes = downloaded_bytes.saturating_add(chunk_length as u64);
                    if last_emit.elapsed() >= EMIT_INTERVAL {
                        let _ = progress_app.emit(
                            PROGRESS_EVENT,
                            progress_payload(&progress_id, downloaded_bytes, content_length),
                        );
                        last_emit = Instant::now();
                    }
                },
                || {},
            ) => Some(result),
            _ = cancel_notify.notified() => None,
        };

        cleanup_cancel(&state, &download_id);

        let bytes = match download_result {
            None => return Err(command_error("CANCELLED", "cancelled")),
            Some(Ok(bytes)) => bytes,
            Some(Err(error)) => {
                return Err(classify_updater_error_message(
                    &error.to_string(),
                    "download",
                ));
            }
        };

        let size = bytes.len() as u64;
        let _ = app.emit(
            PROGRESS_EVENT,
            progress_payload(&download_id, size, Some(size)),
        );

        if let Ok(mut ready) = state.ready.lock() {
            *ready = Some((update, bytes));
        }

        Ok(UpdaterDownloaded {
            download_id,
            version,
            size,
        })
    }
}

#[tauri::command]
pub fn updater_cancel(state: State<'_, DesktopUpdaterState>, download_id: String) -> bool {
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (state, download_id);
        false
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let Ok(active) = state.active_cancel.lock() else {
            return false;
        };
        let Some((active_id, notify)) = active.as_ref() else {
            return false;
        };
        if active_id != &download_id {
            return false;
        }
        notify.notify_waiters();
        true
    }
}

#[tauri::command]
pub async fn updater_install_and_restart(
    app: AppHandle,
    state: State<'_, DesktopUpdaterState>,
) -> Result<(), UpdaterCommandError> {
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, state);
        Err(command_error(
            "UNSUPPORTED_PLATFORM",
            "当前平台不支持应用内重启更新。",
        ))
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        if state
            .installing
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(command_error("INSTALL_FAILED", "正在应用更新，请稍候。"));
        }

        let Some((update, bytes)) = state.ready.lock().ok().and_then(|mut ready| ready.take())
        else {
            state.installing.store(false, Ordering::SeqCst);
            return Err(command_error("NO_READY_UPDATE", "找不到已就绪的更新包。"));
        };

        let update_for_install = update.clone();
        let bytes_for_install = bytes.clone();
        let install_result = tauri::async_runtime::spawn_blocking(move || {
            update_for_install.install(&bytes_for_install)
        })
        .await;

        match install_result {
            Ok(Ok(())) => {
                #[cfg(target_os = "macos")]
                {
                    cleanup_before_restart(&app);
                    app.restart();
                }
                #[cfg(target_os = "windows")]
                {
                    // Windows 下 passive 模式安装器会退出当前进程并在完成后自动拉起新版。
                    let _ = app;
                    Ok(())
                }
            }
            Ok(Err(error)) => {
                if let Ok(mut ready) = state.ready.lock() {
                    *ready = Some((update, bytes));
                }
                state.installing.store(false, Ordering::SeqCst);
                Err(classify_updater_error_message(
                    &error.to_string(),
                    "install",
                ))
            }
            Err(join_error) => {
                if let Ok(mut ready) = state.ready.lock() {
                    *ready = Some((update, bytes));
                }
                state.installing.store(false, Ordering::SeqCst);
                Err(command_error(
                    "INSTALL_FAILED",
                    format!("更新安装线程异常：{join_error}"),
                ))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_download_id_safely() {
        assert!(validate_download_id("update_123-abc_XYZ").is_ok());
        assert!(validate_download_id("").is_err());
        assert!(validate_download_id("../bad").is_err());
        assert!(validate_download_id(&"a".repeat(DOWNLOAD_ID_MAX_LEN + 1)).is_err());
    }

    #[test]
    fn classifies_signature_and_network_errors() {
        assert_eq!(
            classify_updater_error_message("invalid signature verification failed", "download").code,
            "SIGNATURE_INVALID"
        );
        assert_eq!(
            classify_updater_error_message("error decoding minisign public key", "download").code,
            "SIGNATURE_INVALID"
        );
        assert_eq!(
            classify_updater_error_message("error sending request: dns error", "check").code,
            "NETWORK"
        );
        assert_eq!(
            classify_updater_error_message("unexpected status code 503", "check").code,
            "HTTP_ERROR"
        );
        assert_eq!(
            classify_updater_error_message("something weird happened", "download").code,
            "DOWNLOAD_FAILED"
        );
    }

    #[test]
    fn classifies_install_permission_and_readonly_errors() {
        assert_eq!(
            classify_updater_error_message("Permission denied (os error 13)", "install").code,
            "INSTALL_PERMISSION_DENIED"
        );
        assert_eq!(
            classify_updater_error_message("Read-only file system (os error 30)", "install").code,
            "INSTALL_PERMISSION_DENIED"
        );
        assert_eq!(
            classify_updater_error_message("Access is denied. (os error 5)", "install").code,
            "INSTALL_PERMISSION_DENIED"
        );
        assert_eq!(
            classify_updater_error_message("corrupt archive payload", "install").code,
            "INSTALL_FAILED"
        );
    }
}
