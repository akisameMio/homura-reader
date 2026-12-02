// 阅读纸面原生单帧快照（仅桌面端实现，Android 由 android-system-bars 插件提供）
//
// 卷页开始时直接从 WebView 合成器捕获单张页面快照，避免克隆整章 Shadow DOM
// 与多栏图层。macOS / Linux 输出带 "RGBA" / "RGBV" 与尺寸头的紧致像素，
// Windows 输出 PNG 字节，统一通过 tauri::ipc::Response 二进制通道回传前端。

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSnapshotArgs {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub full_viewport: Option<bool>,
    pub max_dimension: Option<u32>,
    pub after_screen_updates: Option<bool>,
}

fn validate_args(args: &CaptureSnapshotArgs) -> Result<u32, String> {
    if !args.x.is_finite()
        || !args.y.is_finite()
        || !args.width.is_finite()
        || !args.height.is_finite()
        || args.width <= 0.0
        || args.height <= 0.0
    {
        return Err("NATIVE_INVALID_DATA: 无效的快照区域尺寸".to_string());
    }
    Ok(args.max_dimension.unwrap_or(2048).clamp(256, 2560))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn scaled_dimensions(src_w: usize, src_h: usize, max_dim: u32) -> (usize, usize) {
    let max_d = max_dim as usize;
    let longest = src_w.max(src_h);
    if longest <= max_d {
        return (src_w.max(1), src_h.max(1));
    }
    let scale = max_d as f64 / longest as f64;
    let out_w = ((src_w as f64 * scale).round() as usize).max(1);
    let out_h = ((src_h as f64 * scale).round() as usize).max(1);
    (out_w, out_h)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn rgba_packet(width: usize, height: usize, viewport: bool) -> Vec<u8> {
    let mut buf = vec![0u8; 12 + width * height * 4];
    buf[0..4].copy_from_slice(if viewport { b"RGBV" } else { b"RGBA" });
    buf[4..8].copy_from_slice(&(width as u32).to_le_bytes());
    buf[8..12].copy_from_slice(&(height as u32).to_le_bytes());
    buf
}

#[tauri::command]
pub async fn capture_page_snapshot(
    webview: tauri::Webview,
    args: CaptureSnapshotArgs,
) -> Result<tauri::ipc::Response, String> {
    let max_dim = validate_args(&args)?;

    #[cfg(target_os = "macos")]
    {
        return capture_macos(webview, args, max_dim).await;
    }

    #[cfg(target_os = "windows")]
    {
        let _ = max_dim;
        return capture_windows(webview).await;
    }

    #[cfg(target_os = "linux")]
    {
        let _ = args;
        return capture_linux(webview, max_dim).await;
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (webview, max_dim);
        Err("NATIVE_UNSUPPORTED: 当前平台不支持桌面原生快照".to_string())
    }
}

#[cfg(target_os = "macos")]
async fn capture_macos(
    webview: tauri::Webview,
    args: CaptureSnapshotArgs,
    max_dim: u32,
) -> Result<tauri::ipc::Response, String> {
    use std::sync::{Arc, Mutex};

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSImage;
    use objc2_core_foundation::{CGPoint, CGRect, CGSize};
    use objc2_core_graphics::{
        CGBitmapContextCreate, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo,
        CGImageByteOrderInfo,
    };
    use objc2_foundation::{NSError, NSNumber};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
    use tokio::sync::oneshot;

    let (tx, rx) = oneshot::channel::<Result<Vec<u8>, String>>();
    let shared_tx = Arc::new(Mutex::new(Some(tx)));

    let dispatch_tx = Arc::clone(&shared_tx);
    webview
        .with_webview(move |platform| {
            let wk = unsafe { &*platform.inner().cast::<WKWebView>() };
            let mtm = unsafe { MainThreadMarker::new_unchecked() };
            let config = unsafe { WKSnapshotConfiguration::new(mtm) };
            let bounds = wk.bounds();
            let right = bounds.origin.x + bounds.size.width;
            let bottom = bounds.origin.y + bounds.size.height;
            let full_viewport = args.full_viewport.unwrap_or(false);
            let rect = if full_viewport {
                bounds
            } else {
                let left = args.x.max(bounds.origin.x).min(right);
                let top = args.y.max(bounds.origin.y).min(bottom);
                CGRect::new(
                    CGPoint::new(left, top),
                    CGSize::new(
                        (args.x + args.width).min(right) - left,
                        (args.y + args.height).min(bottom) - top,
                    ),
                )
            };
            if rect.size.width < 1.0 || rect.size.height < 1.0 {
                if let Ok(mut guard) = dispatch_tx.lock() {
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(Err(
                            "NATIVE_INVALID_DATA: 快照区域不在 WebView 内".to_string()
                        ));
                    }
                }
                return;
            }
            let snapshot_width = rect
                .size
                .width
                .min(max_dim as f64 * rect.size.width / rect.size.width.max(rect.size.height));
            unsafe {
                config.setRect(rect);
                config.setSnapshotWidth(Some(&NSNumber::numberWithDouble(snapshot_width)));
                config.setAfterScreenUpdates(args.after_screen_updates.unwrap_or(true));
            }

            let cb_tx = Arc::clone(&dispatch_tx);
            let handler = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                let reply = |result: Result<Vec<u8>, String>| {
                    if let Ok(mut guard) = cb_tx.lock() {
                        if let Some(sender) = guard.take() {
                            let _ = sender.send(result);
                        }
                    }
                };

                if !error.is_null() {
                    let desc = unsafe { (*error).localizedDescription().to_string() };
                    reply(Err(format!(
                        "NATIVE_COMMAND_FAILED: WKWebView 快照失败: {desc}"
                    )));
                    return;
                }
                if image.is_null() {
                    reply(Err(
                        "NATIVE_COMMAND_FAILED: WKWebView 未返回快照图像".to_string()
                    ));
                    return;
                }

                let cg_image = unsafe {
                    (*image).CGImageForProposedRect_context_hints(std::ptr::null_mut(), None, None)
                };
                let Some(cg_image) = cg_image else {
                    reply(Err("NATIVE_COMMAND_FAILED: 无法提取 CGImage".to_string()));
                    return;
                };

                let src_w = CGImage::width(Some(&cg_image));
                let src_h = CGImage::height(Some(&cg_image));
                if src_w == 0 || src_h == 0 {
                    reply(Err("NATIVE_COMMAND_FAILED: 快照图像尺寸为空".to_string()));
                    return;
                }

                let (out_w, out_h) = scaled_dimensions(src_w, src_h, max_dim);
                let Some(color_space) = CGColorSpace::new_device_rgb() else {
                    reply(Err(
                        "NATIVE_COMMAND_FAILED: 创建 RGB 色彩空间失败".to_string()
                    ));
                    return;
                };

                let mut buf = rgba_packet(out_w, out_h, full_viewport);
                let bitmap_info =
                    CGImageAlphaInfo::PremultipliedLast.0 | CGImageByteOrderInfo::Order32Big.0;
                let ctx = unsafe {
                    CGBitmapContextCreate(
                        buf[12..].as_mut_ptr().cast(),
                        out_w,
                        out_h,
                        8,
                        out_w * 4,
                        Some(&color_space),
                        bitmap_info,
                    )
                };
                let Some(ctx) = ctx else {
                    reply(Err("NATIVE_COMMAND_FAILED: 创建位图上下文失败".to_string()));
                    return;
                };

                let rect = CGRect::new(
                    CGPoint::new(0.0, 0.0),
                    CGSize::new(out_w as f64, out_h as f64),
                );
                CGContext::draw_image(Some(&ctx), rect, Some(&cg_image));
                drop(ctx);
                reply(Ok(buf));
            });

            unsafe {
                wk.takeSnapshotWithConfiguration_completionHandler(Some(&config), &handler);
            }
        })
        .map_err(|err| format!("NATIVE_COMMAND_FAILED: 调度 WKWebView 快照失败: {err}"))?;

    let bytes = rx
        .await
        .map_err(|_| "NATIVE_COMMAND_FAILED: 快照回调通道意外关闭".to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(target_os = "windows")]
async fn capture_windows(webview: tauri::Webview) -> Result<tauri::ipc::Response, String> {
    use std::sync::{Arc, Mutex};

    use tokio::sync::oneshot;
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
    use windows::Win32::System::Com::{IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};

    let (tx, rx) = oneshot::channel::<Result<Vec<u8>, String>>();
    let shared_tx = Arc::new(Mutex::new(Some(tx)));
    let dispatch_tx = Arc::clone(&shared_tx);

    webview
        .with_webview(move |platform| {
            let reply = |result: Result<Vec<u8>, String>| {
                if let Ok(mut guard) = dispatch_tx.lock() {
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(result);
                    }
                }
            };

            let core = match unsafe { platform.controller().CoreWebView2() } {
                Ok(core) => core,
                Err(err) => {
                    reply(Err(format!(
                        "NATIVE_COMMAND_FAILED: 获取 CoreWebView2 失败: {err}"
                    )));
                    return;
                }
            };

            let stream: IStream = match unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true) } {
                Ok(stream) => stream,
                Err(err) => {
                    reply(Err(format!("NATIVE_COMMAND_FAILED: 创建内存流失败: {err}")));
                    return;
                }
            };

            let cb_tx = Arc::clone(&dispatch_tx);
            let cb_stream = stream.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |hr| {
                let send = |result: Result<Vec<u8>, String>| {
                    if let Ok(mut guard) = cb_tx.lock() {
                        if let Some(sender) = guard.take() {
                            let _ = sender.send(result);
                        }
                    }
                };

                if let Err(err) = hr {
                    send(Err(format!(
                        "NATIVE_COMMAND_FAILED: WebView2 快照失败: {err}"
                    )));
                    return Ok(());
                }

                let mut stat = STATSTG::default();
                if let Err(err) = unsafe { cb_stream.Stat(&mut stat, STATFLAG_NONAME) } {
                    send(Err(format!(
                        "NATIVE_COMMAND_FAILED: 读取快照流长度失败: {err}"
                    )));
                    return Ok(());
                }
                const MAX_PNG_BYTES: u64 = 32 * 1024 * 1024;
                if stat.cbSize > MAX_PNG_BYTES {
                    send(Err(
                        "NATIVE_COMMAND_FAILED: WebView2 快照数据超出纹理上限".to_string()
                    ));
                    return Ok(());
                }
                let size = stat.cbSize as usize;
                if size == 0 {
                    send(Err("NATIVE_COMMAND_FAILED: 快照流为空".to_string()));
                    return Ok(());
                }
                if let Err(err) = unsafe { cb_stream.Seek(0, STREAM_SEEK_SET, None) } {
                    send(Err(format!(
                        "NATIVE_COMMAND_FAILED: 重置快照流位置失败: {err}"
                    )));
                    return Ok(());
                }
                let mut bytes = vec![0u8; size];
                let mut read = 0u32;
                let hr_read = unsafe {
                    cb_stream.Read(bytes.as_mut_ptr().cast(), size as u32, Some(&mut read))
                };
                if hr_read.is_err() {
                    send(Err(format!(
                        "NATIVE_COMMAND_FAILED: 读取快照数据失败: {hr_read:?}"
                    )));
                    return Ok(());
                }
                bytes.truncate(read as usize);
                send(Ok(bytes));
                Ok(())
            }));

            if let Err(err) = unsafe {
                core.CapturePreview(
                    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                    &stream,
                    &handler,
                )
            } {
                reply(Err(format!(
                    "NATIVE_COMMAND_FAILED: 调用 CapturePreview 失败: {err}"
                )));
            }
        })
        .map_err(|err| format!("NATIVE_COMMAND_FAILED: 调度 WebView2 快照失败: {err}"))?;

    let bytes = rx
        .await
        .map_err(|_| "NATIVE_COMMAND_FAILED: 快照回调通道意外关闭".to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(target_os = "linux")]
async fn capture_linux(
    webview: tauri::Webview,
    max_dim: u32,
) -> Result<tauri::ipc::Response, String> {
    use std::sync::{Arc, Mutex};

    use tokio::sync::oneshot;
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

    let (tx, rx) = oneshot::channel::<Result<Vec<u8>, String>>();
    let shared_tx = Arc::new(Mutex::new(Some(tx)));
    let dispatch_tx = Arc::clone(&shared_tx);

    webview
        .with_webview(move |platform| {
            let wk = platform.inner();
            let cb_tx = Arc::clone(&dispatch_tx);
            wk.snapshot(
                SnapshotRegion::Visible,
                SnapshotOptions::NONE,
                None::<&webkit2gtk::gio::Cancellable>,
                move |res| {
                    let reply = |result: Result<Vec<u8>, String>| {
                        if let Ok(mut guard) = cb_tx.lock() {
                            if let Some(sender) = guard.take() {
                                let _ = sender.send(result);
                            }
                        }
                    };

                    let surface = match res {
                        Ok(surface) => surface,
                        Err(err) => {
                            reply(Err(format!(
                                "NATIVE_COMMAND_FAILED: WebKitGTK 快照失败: {err}"
                            )));
                            return;
                        }
                    };

                    let image_surface = match cairo::ImageSurface::try_from(surface) {
                        Ok(s) => s,
                        Err(_) => {
                            reply(Err(
                                "NATIVE_COMMAND_FAILED: 快照表面不是 ImageSurface".to_string()
                            ));
                            return;
                        }
                    };
                    let src_w = image_surface.width().max(0) as usize;
                    let src_h = image_surface.height().max(0) as usize;
                    if src_w == 0 || src_h == 0 {
                        reply(Err("NATIVE_COMMAND_FAILED: 快照图像尺寸为空".to_string()));
                        return;
                    }

                    let (out_w, out_h) = scaled_dimensions(src_w, src_h, max_dim);
                    let mut out_surface = match cairo::ImageSurface::create(
                        cairo::Format::ARgb32,
                        out_w as i32,
                        out_h as i32,
                    ) {
                        Ok(s) => s,
                        Err(err) => {
                            reply(Err(format!(
                                "NATIVE_COMMAND_FAILED: 创建 Cairo 位图失败: {err}"
                            )));
                            return;
                        }
                    };

                    if let Ok(ctx) = cairo::Context::new(&out_surface) {
                        let sx = out_w as f64 / src_w as f64;
                        let sy = out_h as f64 / src_h as f64;
                        ctx.scale(sx, sy);
                        let _ = ctx.set_source_surface(&image_surface, 0.0, 0.0);
                        let _ = ctx.paint();
                    }
                    drop(image_surface);
                    out_surface.flush();

                    let stride = out_surface.stride() as usize;
                    let Ok(data) = out_surface.data() else {
                        reply(Err("NATIVE_COMMAND_FAILED: 读取 Cairo 像素失败".to_string()));
                        return;
                    };

                    let mut buf = rgba_packet(out_w, out_h, true);
                    let dst = &mut buf[12..];
                    for y in 0..out_h {
                        let row = &data[y * stride..y * stride + out_w * 4];
                        for x in 0..out_w {
                            let i = x * 4;
                            let o = (y * out_w + x) * 4;
                            // Cairo Format::ARgb32 为本机端序 32 位 [A, R, G, B]
                            let pixel =
                                u32::from_ne_bytes([row[i], row[i + 1], row[i + 2], row[i + 3]]);
                            dst[o] = ((pixel >> 16) & 0xff) as u8;
                            dst[o + 1] = ((pixel >> 8) & 0xff) as u8;
                            dst[o + 2] = (pixel & 0xff) as u8;
                            dst[o + 3] = ((pixel >> 24) & 0xff) as u8;
                        }
                    }
                    reply(Ok(buf));
                },
            );
        })
        .map_err(|err| format!("NATIVE_COMMAND_FAILED: 调度 WebKitGTK 快照失败: {err}"))?;

    let bytes = rx
        .await
        .map_err(|_| "NATIVE_COMMAND_FAILED: 快照回调通道意外关闭".to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}
