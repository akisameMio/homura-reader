#[cfg(desktop)]
use std::sync::mpsc;
#[cfg(desktop)]
use std::time::{Duration, Instant};

#[cfg(desktop)]
use tauri::{Manager, WindowEvent};

mod android_proxy;
mod backgrounds;
mod chm_archive;
mod cover_thumb;
mod desktop_archive;
mod desktop_updater;
mod dev_storybook;
mod gdrive_books;
mod gdrive_guide;
mod gdrive_oauth;
mod gdrive_sync;
mod log_export;
mod metadata_store;
mod mobi_parser;
mod native_import;
mod native_reference;
mod onedrive_books;
mod onedrive_oauth;
mod onedrive_sync;
mod page_snapshot;
mod storage_stats;
mod sync_webdav;
mod system_fonts;
mod text_decoder;
mod tts_audio_cache;
mod tts_http;
mod tts_local;
mod tts_local_llama;
mod tts_native;
mod update_downloader;
mod webdav_books;
#[cfg(desktop)]
mod window_state;

// 全屏退出（macOS 的 Space 切换动画、Windows 的窗口样式重设）会让 WebView 丢掉键盘焦点，
// 导致 F 键失灵。这里用一个常驻工作线程监听窗口尺寸变化：每次「全屏 → 窗口」后持续 2s
// 把焦点塞回 WebView。状态是逐帧采样的，连续快速切换也不会漏掉过渡。
// 仅在桌面端编译：移动端没有键盘焦点与全屏窗口概念
#[cfg(desktop)]
fn spawn_focus_worker(window: tauri::WebviewWindow) {
    let (tx, rx) = mpsc::channel::<()>();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Resized(_)) {
            let _ = tx.send(());
        }
    });

    std::thread::spawn(move || {
        let mut was_fullscreen = window.is_fullscreen().unwrap_or(false);
        let mut focus_until: Option<Instant> = None;
        let mut window_focus_until: Option<Instant> = None;

        loop {
            if focus_until.is_some() {
                // 恢复期内按 100ms 采样，顺便吞掉这期间的事件
                std::thread::sleep(Duration::from_millis(100));
                while rx.try_recv().is_ok() {}
            } else {
                match rx.recv() {
                    Ok(()) => {}
                    Err(_) => return,
                }
                // 合并短时间内的连续 resize 事件，等系统把全屏状态落定
                std::thread::sleep(Duration::from_millis(80));
                while rx.try_recv().is_ok() {}
            }

            let now_fullscreen = window.is_fullscreen().unwrap_or(false);
            if now_fullscreen != was_fullscreen {
                was_fullscreen = now_fullscreen;
                if now_fullscreen {
                    // 重新进入全屏，取消尚未完成的恢复
                    focus_until = None;
                    window_focus_until = None;
                } else {
                    // macOS 退出全屏约 0.6s 后才真正丢键盘焦点，守 2s 覆盖整个过渡；
                    // 窗口本身失焦的情况只在前 1s 尝试抢回，避免用户切走后还硬抢
                    focus_until = Some(Instant::now() + Duration::from_secs(2));
                    window_focus_until = Some(Instant::now() + Duration::from_secs(1));
                }
            }

            let Some(until) = focus_until else { continue };

            if !window.is_focused().unwrap_or(true)
                && window_focus_until.is_some_and(|deadline| Instant::now() < deadline)
            {
                let _ = window.set_focus();
            }

            // webview.set_focus 只影响本窗口内部的键盘焦点，不会抢别的 App
            // （macOS 走 makeFirstResponder，Windows 走 MoveFocus），否则按 F 没反应
            let webview: &tauri::Webview = window.as_ref();
            if webview.set_focus().is_err() {
                focus_until = None;
                window_focus_until = None;
                continue;
            }

            if Instant::now() >= until {
                focus_until = None;
                window_focus_until = None;
            }
        }
    });
}

#[tauri::command]
fn window_titlebar_inset() -> f32 {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    return window_state::titlebar_inset();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    return 0.0;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(update_downloader::UpdateDownloadState::default())
        .manage(desktop_updater::DesktopUpdaterState::default())
        .manage(desktop_archive::DesktopArchiveState::default())
        .manage(chm_archive::ChmArchiveState::default())
        .manage(native_reference::NativeReferenceState::default())
        .manage(metadata_store::MetadataState::default())
        .manage(dev_storybook::StorybookDevState::default())
        .manage(gdrive_oauth::GDriveState::default())
        .manage(onedrive_oauth::OneDriveState::default())
        .manage(tts_audio_cache::TtsAudioCacheState::default())
        .manage(tts_local::TtsLocalState::default())
        .manage(tts_native::TtsNativeState::default())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .plugin(tauri_plugin_android_toast::init())
        .plugin(tauri_plugin_android_predictive_back::init())
        .plugin(tauri_plugin_android_installer::init())
        .plugin(tauri_plugin_android_archive::init())
        .plugin(tauri_plugin_android_system_bars::init())
        .plugin(tauri_plugin_android_volume_keys::init())
        .plugin(tauri_plugin_android_tts::init())
        .invoke_handler(tauri::generate_handler![
            window_titlebar_inset,
            system_fonts::list_system_fonts,
            system_fonts::list_system_fonts_info,
            webdav_books::webdav_read,
            gdrive_oauth::gdrive_load_status,
            gdrive_oauth::gdrive_save_client_config,
            gdrive_oauth::gdrive_import_client_json,
            gdrive_oauth::gdrive_activate_builtin,
            gdrive_oauth::gdrive_start_oauth,
            gdrive_oauth::gdrive_wait_oauth,
            gdrive_oauth::gdrive_cancel_oauth,
            gdrive_guide::gdrive_start_guide,
            gdrive_guide::gdrive_stop_guide,
            gdrive_oauth::gdrive_set_root_folder,
            gdrive_oauth::gdrive_disconnect,
            gdrive_books::gdrive_check_connection,
            gdrive_books::gdrive_list_folder,
            gdrive_books::gdrive_list_drives,
            gdrive_books::gdrive_search_files,
            gdrive_books::gdrive_get_file_meta,
            gdrive_books::gdrive_read_range,
            gdrive_sync::gdrive_sync_read,
            gdrive_sync::gdrive_sync_write,
            onedrive_oauth::onedrive_load_status,
            onedrive_oauth::onedrive_save_client_config,
            onedrive_oauth::onedrive_activate_builtin,
            onedrive_oauth::onedrive_start_oauth,
            onedrive_oauth::onedrive_wait_oauth,
            onedrive_oauth::onedrive_cancel_oauth,
            onedrive_oauth::onedrive_set_root_folder,
            onedrive_oauth::onedrive_disconnect,
            onedrive_books::onedrive_check_connection,
            onedrive_books::onedrive_list_folder,
            onedrive_books::onedrive_search_files,
            onedrive_books::onedrive_get_file_meta,
            onedrive_books::onedrive_read_range,
            onedrive_sync::onedrive_sync_read,
            onedrive_sync::onedrive_sync_write,
            sync_webdav::sync_webdav_request,
            sync_webdav::sync_fingerprint_source,
            sync_webdav::sync_webdav_save_credentials,
            sync_webdav::sync_webdav_load_credentials,
            sync_webdav::sync_webdav_clear_credentials,
            update_downloader::download_update_asset,
            update_downloader::cancel_update_download,
            update_downloader::open_update_file,
            update_downloader::fetch_release_feed,
            update_downloader::fetch_release_assets,
            desktop_updater::updater_check,
            desktop_updater::updater_download,
            desktop_updater::updater_cancel,
            desktop_updater::updater_install_and_restart,
            text_decoder::decode_text_bytes,
            mobi_parser::parse_mobi_container,
            mobi_parser::parse_mobi_file_metadata,
            mobi_parser::parse_mobi_file_container,
            cover_thumb::create_cover_thumbnail,
            cover_thumb::create_cover_thumbnail_from_archive,
            native_import::stage_import_path,
            native_import::scan_import_paths,
            native_reference::pick_native_reference,
            native_reference::pick_native_reference_folder,
            native_reference::inspect_native_reference,
            native_reference::forget_native_reference,
            native_reference::read_native_reference_range,
            native_reference::hash_native_reference,
            metadata_store::metadata_load,
            metadata_store::metadata_load_book_covers,
            metadata_store::metadata_replace_all,
            metadata_store::metadata_upsert_book,
            metadata_store::metadata_upsert_books,
            metadata_store::metadata_delete_book,
            metadata_store::metadata_save_collections,
            metadata_store::metadata_save_progress,
            metadata_store::metadata_clear_progress,
            metadata_store::metadata_clear_all,
            log_export::export_runtime_logs,
            storage_stats::storage_stats,
            desktop_archive::open,
            desktop_archive::open_document,
            desktop_archive::extract,
            desktop_archive::read_text_batch,
            desktop_archive::close,
            desktop_archive::clear_book,
            desktop_archive::clear_all,
            chm_archive::chm_open,
            chm_archive::chm_read_text_batch,
            chm_archive::chm_read_binary,
            chm_archive::chm_close,
            chm_archive::chm_clear_book,
            chm_archive::chm_clear_all,
            backgrounds::save_background,
            backgrounds::resolve_background,
            backgrounds::delete_background,
            page_snapshot::capture_page_snapshot,
            dev_storybook::open_storybook_window,
            tts_native::tts_native_capabilities,
            tts_native::tts_native_list_voices,
            tts_native::tts_native_speak,
            tts_native::tts_native_pause,
            tts_native::tts_native_resume,
            tts_native::tts_native_stop,
            tts_http::tts_http_synthesize,
            tts_http::tts_http_save_credentials,
            tts_http::tts_http_load_credentials,
            tts_http::tts_http_clear_credentials,
            tts_local::tts_local_status,
            tts_local::tts_local_install,
            tts_local::tts_local_cancel,
            tts_local::tts_local_uninstall,
            tts_local::tts_local_import_archive,
            tts_local::tts_local_pick_ref_audio,
            tts_local::tts_local_synthesize,
            tts_local::tts_local_synthesize_stream,
            tts_local::tts_local_cancel_synth,
            tts_local::tts_local_unload,
            tts_audio_cache::tts_cache_get,
            tts_audio_cache::tts_cache_get_by_hash,
            tts_audio_cache::tts_cache_list_book_entries,
            tts_audio_cache::tts_cache_put,
            tts_audio_cache::tts_cache_has_batch,
            tts_audio_cache::tts_cache_stats,
            tts_audio_cache::tts_cache_set_book_pinned,
            tts_audio_cache::tts_cache_clear,
            tts_audio_cache::tts_cache_export_chapter,
            tts_audio_cache::tts_cache_export_chapters_dir,
        ])
        .setup(|app| {
            #[cfg(desktop)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    #[cfg(any(target_os = "macos", target_os = "windows"))]
                    if let Err(err) = window_state::enable_titlebar_overlay(&window) {
                        eprintln!("设置标题栏布局失败: {err}");
                    }
                    window_state::restore(&window);
                    window_state::attach(window.clone());
                    spawn_focus_worker(window);
                }
            }
            #[cfg(not(desktop))]
            let _ = app;
            Ok(())
        })
        // 窗口在配置里以不可见状态创建，等页面首帧渲染完成后再显示，避免启动时先黑屏
        .on_page_load(|webview, payload| {
            #[cfg(desktop)]
            {
                if payload.event() == tauri::webview::PageLoadEvent::Finished {
                    let window = webview.window();
                    if window.label() != "main" {
                        return;
                    }
                    let position = window_state::position_before_show(&window);
                    if let Err(err) = window.show() {
                        eprintln!("显示主窗口失败: {err}");
                    } else {
                        window_state::reapply_position(&window, position);
                    }
                }
            }
            #[cfg(not(desktop))]
            let _ = (webview, payload);
        })
        .build(tauri::generate_context!())
        .expect("error while building HOMURA")
        .run(|app, event| {
            #[cfg(desktop)]
            if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
                if let Some(window) = app.get_webview_window("main") {
                    window_state::save_current(&window);
                }
                app.state::<gdrive_oauth::GDriveState>().stop_guide();
                app.state::<dev_storybook::StorybookDevState>().cleanup();
                app.state::<tts_local::TtsLocalState>().unload();
                app.state::<tts_native::TtsNativeState>().stop_all();
            }
            #[cfg(desktop)]
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<gdrive_oauth::GDriveState>().stop_guide();
                app.state::<dev_storybook::StorybookDevState>().cleanup();
                app.state::<tts_local::TtsLocalState>().unload();
                app.state::<tts_native::TtsNativeState>().stop_all();
            }
            #[cfg(not(desktop))]
            let _ = (app, event);
        })
}
