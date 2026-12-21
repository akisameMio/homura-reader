/* ============================================================================
   HOMURA · 开发期 Storybook 原生窗口与启动器
   ----------------------------------------------------------------------------
   仅在 debug_assertions（npm run dev / npm run android:dev）下生效，Release
   构建直接拒绝调用，也不放松 tauri.conf.json 的 csp / devCsp。
   - 桌面端：必要时自动拉起 `npm run storybook`，打开独立原生 WebView 窗口。
   - 移动端：检测局域网 / adb reverse 端口可达后在单 Activity WebView 内导航打开。
   ========================================================================== */

#[cfg(all(debug_assertions, desktop))]
use std::path::Path;
#[cfg(all(debug_assertions, desktop))]
use std::process::{Child, Command, Stdio};
#[cfg(all(debug_assertions, desktop))]
use std::sync::Mutex;
#[cfg(debug_assertions)]
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
#[cfg(debug_assertions)]
use std::time::Duration;

#[cfg(all(debug_assertions, desktop))]
use std::time::Instant;

#[cfg(debug_assertions)]
use tauri::{Manager, Url};

#[derive(Default)]
pub(crate) struct StorybookDevState {
    #[cfg(all(debug_assertions, desktop))]
    child: Mutex<Option<Child>>,
}

impl StorybookDevState {
    #[cfg(desktop)]
    pub(crate) fn cleanup(&self) {
        #[cfg(all(debug_assertions, desktop))]
        {
            if let Ok(mut guard) = self.child.lock() {
                if let Some(mut child) = guard.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }
}

#[cfg(debug_assertions)]
fn is_allowed_host(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let trimmed = host.trim_start_matches('[').trim_end_matches(']');
    match trimmed.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        Ok(IpAddr::V6(ip)) => ip.is_loopback(),
        Err(_) => false,
    }
}

#[cfg(all(debug_assertions, desktop))]
fn is_loopback_host(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let trimmed = host.trim_start_matches('[').trim_end_matches(']');
    match trimmed.parse::<IpAddr>() {
        Ok(ip) => ip.is_loopback(),
        Err(_) => false,
    }
}

#[cfg(debug_assertions)]
fn validate_storybook_url(raw: &str) -> Result<(Url, String, u16), String> {
    let parsed = Url::parse(raw).map_err(|err| format!("Storybook 地址无效：{err}"))?;
    if parsed.scheme() != "http" {
        return Err("仅允许本机或内网 http:// Storybook 地址".to_string());
    }
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "Storybook 地址缺少有效端口".to_string())?;
    if port < 1024 {
        return Err("Storybook 端口必须大于等于 1024".to_string());
    }
    if !is_allowed_host(&parsed) {
        return Err("仅允许访问 localhost 或局域网私有 IP 的 Storybook".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Storybook 地址缺少主机名".to_string())?
        .to_string();
    Ok((parsed, host, port))
}

#[cfg(debug_assertions)]
fn is_tcp_reachable(host: &str, port: u16, timeout: Duration) -> bool {
    let trimmed = host.trim_start_matches('[').trim_end_matches(']');
    let Ok(addrs) = (trimmed, port).to_socket_addrs() else {
        return false;
    };
    for addr in addrs {
        if TcpStream::connect_timeout(&addr, timeout).is_ok() {
            return true;
        }
    }
    false
}

#[cfg(all(debug_assertions, desktop))]
fn spawn_storybook_process() -> Result<Child, String> {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let project_root = manifest_dir
        .parent()
        .ok_or_else(|| "无法定位项目根目录".to_string())?;

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", "npm", "run", "storybook"]);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = Command::new("npm");
        c.args(["run", "storybook"]);
        c
    };

    cmd.current_dir(project_root)
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    cmd.spawn()
        .map_err(|err| format!("自动启动 Storybook 失败，请手动运行 npm run storybook：{err}"))
}

#[cfg(all(debug_assertions, desktop))]
fn ensure_desktop_storybook_server(
    state: &StorybookDevState,
    host: &str,
    port: u16,
    is_loopback: bool,
) -> Result<(), String> {
    if is_tcp_reachable(host, port, Duration::from_millis(250)) {
        return Ok(());
    }
    if !is_loopback {
        return Err(format!(
            "无法连接 Storybook（{host}:{port}），请确认对应机器已运行 npm run storybook"
        ));
    }

    {
        let mut guard = state
            .child
            .lock()
            .map_err(|_| "Storybook 进程状态锁异常".to_string())?;
        let alive = match guard.as_mut() {
            Some(child) => match child.try_wait() {
                Ok(None) => true,
                _ => {
                    *guard = None;
                    false
                }
            },
            None => false,
        };
        if !alive {
            *guard = Some(spawn_storybook_process()?);
        }
    }

    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if is_tcp_reachable(host, port, Duration::from_millis(250)) {
            return Ok(());
        }
        if let Ok(mut guard) = state.child.lock() {
            if let Some(child) = guard.as_mut() {
                if let Ok(Some(status)) = child.try_wait() {
                    *guard = None;
                    return Err(format!("Storybook 进程提前退出（{status}），请查看终端日志"));
                }
            }
        }
        std::thread::sleep(Duration::from_millis(250));
    }

    Err("等待 Storybook 启动超时（30s），请检查终端日志或手动运行 npm run storybook".to_string())
}

#[tauri::command]
pub async fn open_storybook_window(
    app: tauri::AppHandle,
    state: tauri::State<'_, StorybookDevState>,
    url: String,
) -> Result<String, String> {
    #[cfg(not(debug_assertions))]
    {
        let _ = (app, state, url);
        Err("仅开发环境支持打开 Storybook".to_string())
    }

    #[cfg(debug_assertions)]
    {
        let (parsed, host, port) = validate_storybook_url(&url)?;

        #[cfg(desktop)]
        {
            let loopback = is_loopback_host(&parsed);
            if !is_tcp_reachable(&host, port, Duration::from_millis(250)) {
                // 等待启动放进阻塞线程，避免卡住主事件循环
                let app_handle = app.clone();
                let host_clone = host.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let dev_state = app_handle.state::<StorybookDevState>();
                    ensure_desktop_storybook_server(&dev_state, &host_clone, port, loopback)
                })
                .await
                .map_err(|err| format!("启动 Storybook 任务异常：{err}"))??;
            }
            let _ = state;

            if let Some(existing) = app.get_webview_window("storybook") {
                let _ = existing.unminimize();
                let _ = existing.show();
                existing
                    .set_focus()
                    .map_err(|err| format!("聚焦 Storybook 窗口失败：{err}"))?;
                return Ok("focused".to_string());
            }

            tauri::WebviewWindowBuilder::new(
                &app,
                "storybook",
                tauri::WebviewUrl::External(parsed),
            )
            .title("HOMURA — Storybook")
            .inner_size(1280.0, 860.0)
            .min_inner_size(390.0, 600.0)
            .resizable(true)
            .visible(true)
            .build()
            .map_err(|err| format!("创建 Storybook 窗口失败：{err}"))?;

            Ok("opened".to_string())
        }

        #[cfg(mobile)]
        {
            let _ = state;
            let host_clone = host.clone();
            let reachable = tauri::async_runtime::spawn_blocking(move || {
                is_tcp_reachable(&host_clone, port, Duration::from_millis(1500))
            })
            .await
            .unwrap_or(false);

            if !reachable {
                return Err(format!(
                    "无法连接 Storybook（{host}:{port}），请在电脑终端运行 npm run storybook（USB 调试请执行 adb reverse tcp:{port} tcp:{port}）"
                ));
            }

            let window = app
                .get_webview_window("main")
                .ok_or_else(|| "找不到主 WebView 窗口".to_string())?;
            window
                .navigate(parsed)
                .map_err(|err| format!("跳转到 Storybook 失败：{err}"))?;
            Ok("navigated".to_string())
        }
    }
}
