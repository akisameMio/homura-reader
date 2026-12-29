/* ============================================================================
HOMURA · Google Drive 本地浏览器交互向导服务
----------------------------------------------------------------------------
在临时 127.0.0.1 随机端口托管零外链交互向导页（复用 CallbackTheme 配色与
中英日三语），支持用户边看中英对照步骤边在浏览器拖入 / 选文件 / 粘贴 JSON
直接回传 HOMURA，并在导入 OAuth 桌面客户端凭据后一键续接 PKCE 登录流程。
========================================================================== */

use crate::gdrive_oauth::{
    apply_imported_client_json, generate_random_urlsafe, html_escape, sanitize_hex_color,
    start_oauth_session, CallbackLang, CallbackTheme, GDriveAuthStatus, GDriveState,
    ANDROID_RETURN_SCHEME, FLOWER_PATH, GDRIVE_STATUS_UPDATED_EVENT, MAX_CLIENT_JSON_BYTES,
    NEXT_SESSION_ID,
};
use serde::Serialize;
use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

const GUIDE_IDLE_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const GUIDE_MAX_LIFETIME: Duration = Duration::from_secs(30 * 60);
const MAX_GUIDE_HEADER_BYTES: usize = 8 * 1024;
const MAX_GUIDE_BODY_BYTES: usize = MAX_CLIENT_JSON_BYTES;
const REQUEST_READ_TIMEOUT: Duration = Duration::from_secs(5);

const DRIVE_API_URL: &str = "https://console.cloud.google.com/apis/library/drive.googleapis.com";
const OAUTH_AUDIENCE_URL: &str = "https://console.cloud.google.com/auth/audience";
const OAUTH_CLIENT_URL: &str = "https://console.cloud.google.com/auth/clients/create";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveGuideStart {
    pub guide_url: String,
    pub session_id: u64,
}

struct ParsedHttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

enum ReadRequestError {
    Empty,
    BadRequest,
    TooLarge,
}

struct GuideHttpResponse {
    status: &'static str,
    content_type: &'static str,
    is_html: bool,
    body: String,
}

impl GuideHttpResponse {
    fn html(status: &'static str, body: String) -> Self {
        Self {
            status,
            content_type: "text/html; charset=utf-8",
            is_html: true,
            body,
        }
    }

    fn json<T: Serialize>(status: &'static str, value: &T) -> Self {
        let body = serde_json::to_string(value)
            .unwrap_or_else(|_| r#"{"ok":false,"code":"INTERNAL","message":"Error"}"#.to_string());
        Self {
            status,
            content_type: "application/json; charset=utf-8",
            is_html: false,
            body,
        }
    }

    fn json_error(status: &'static str, code: &str, message: &str) -> Self {
        let payload = serde_json::json!({
            "ok": false,
            "code": code,
            "message": message,
        });
        Self::json(status, &payload)
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn find_header_end(buf: &[u8]) -> Option<(usize, usize)> {
    for i in 0..buf.len() {
        if i + 3 < buf.len() && &buf[i..i + 4] == b"\r\n\r\n" {
            return Some((i, 4));
        }
        if i + 1 < buf.len() && &buf[i..i + 2] == b"\n\n" {
            return Some((i, 2));
        }
    }
    None
}

async fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpRequest, ReadRequestError> {
    let deadline = Instant::now() + REQUEST_READ_TIMEOUT;
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let (header_end, sep_len) = loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(ReadRequestError::BadRequest);
        }
        let n = tokio::time::timeout(remaining, stream.read(&mut chunk))
            .await
            .map_err(|_| ReadRequestError::BadRequest)?
            .map_err(|_| ReadRequestError::BadRequest)?;
        if n == 0 {
            return Err(ReadRequestError::Empty);
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() > MAX_GUIDE_HEADER_BYTES {
            return Err(ReadRequestError::BadRequest);
        }
    };

    if header_end > MAX_GUIDE_HEADER_BYTES {
        return Err(ReadRequestError::BadRequest);
    }

    let header_text = std::str::from_utf8(&buf[..header_end]).map_err(|_| ReadRequestError::BadRequest)?;
    let mut lines = header_text.split('\n').map(|l| l.trim_end_matches('\r'));
    let request_line = lines.next().ok_or(ReadRequestError::BadRequest)?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or(ReadRequestError::BadRequest)?.to_ascii_uppercase();
    let raw_target = parts.next().ok_or(ReadRequestError::BadRequest)?;
    let path = raw_target
        .split('?')
        .next()
        .unwrap_or("/")
        .to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(ReadRequestError::BadRequest);
        };
        headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
    }

    if headers.contains_key("transfer-encoding") {
        return Err(ReadRequestError::BadRequest);
    }

    let content_length: usize = match headers.get("content-length") {
        Some(raw) => raw.parse::<usize>().map_err(|_| ReadRequestError::BadRequest)?,
        None => 0,
    };
    if content_length > MAX_GUIDE_BODY_BYTES {
        return Err(ReadRequestError::TooLarge);
    }

    let body_start = header_end + sep_len;
    let mut body = Vec::with_capacity(content_length);
    let already_read = buf.len().saturating_sub(body_start);
    if already_read > 0 {
        let take = already_read.min(content_length);
        body.extend_from_slice(&buf[body_start..body_start + take]);
    }
    while body.len() < content_length {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(ReadRequestError::BadRequest);
        }
        let need = (content_length - body.len()).min(chunk.len());
        let n = tokio::time::timeout(remaining, stream.read(&mut chunk[..need]))
            .await
            .map_err(|_| ReadRequestError::BadRequest)?
            .map_err(|_| ReadRequestError::BadRequest)?;
        if n == 0 {
            return Err(ReadRequestError::BadRequest);
        }
        body.extend_from_slice(&chunk[..n]);
    }

    Ok(ParsedHttpRequest {
        method,
        path,
        headers,
        body,
    })
}

async fn write_guide_response(stream: &mut TcpStream, resp: &GuideHttpResponse) {
    let body = resp.body.as_bytes();
    let head = if resp.is_html {
        format!(
            "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Frame-Options: DENY\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'\r\nConnection: close\r\n\r\n",
            resp.status,
            resp.content_type,
            body.len()
        )
    } else {
        format!(
            "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n",
            resp.status,
            resp.content_type,
            body.len()
        )
    };
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(body).await;
    let _ = stream.flush().await;
}

fn validate_host(headers: &HashMap<String, String>, port: u16) -> bool {
    let expected = format!("127.0.0.1:{port}");
    headers
        .get("host")
        .is_some_and(|v| v.trim().eq_ignore_ascii_case(&expected))
}

fn validate_mutation_headers(headers: &HashMap<String, String>, port: u16, token: &str) -> bool {
    let expected_origin = format!("http://127.0.0.1:{port}");
    let origin_ok = headers
        .get("origin")
        .is_some_and(|v| v.trim() == expected_origin);
    let token_ok = headers
        .get("x-homura-token")
        .is_some_and(|v| constant_time_eq(v.trim().as_bytes(), token.as_bytes()));
    origin_ok && token_ok
}

fn localize_import_error(lang: CallbackLang, raw_err: &str) -> (&'static str, &'static str) {
    if raw_err.starts_with("GDRIVE_WEB_CLIENT_UNSUPPORTED") {
        let msg = match lang {
            CallbackLang::Zh => "检测到「Web 应用」类型，请在 Google Cloud 重新创建「桌面应用 / Desktop app」类型的 OAuth 客户端。",
            CallbackLang::En => "Web client JSON is not supported. Please create a Desktop app OAuth client in Google Cloud.",
            CallbackLang::Ja => "「ウェブ アプリケーション」形式は非対応です。「デスクトップ アプリ」の OAuth クライアントを作成してください。",
        };
        return ("GDRIVE_WEB_CLIENT_UNSUPPORTED", msg);
    }
    if raw_err.starts_with("GDRIVE_INVALID_SERVICE_ACCOUNT") {
        let msg = match lang {
            CallbackLang::Zh => "服务账号 JSON 无效，请确认包含有效的 client_email 与 private_key。",
            CallbackLang::En => "Invalid service account JSON. Please verify client_email and private_key.",
            CallbackLang::Ja => "サービスアカウント JSON が無効です。client_email と private_key を確認してください。",
        };
        return ("GDRIVE_INVALID_SERVICE_ACCOUNT", msg);
    }
    let msg = match lang {
        CallbackLang::Zh => "JSON 内容无效，请确认上传的是 Google Cloud 下载的桌面应用 OAuth 或服务账号 JSON。",
        CallbackLang::En => "Invalid JSON. Please upload a Desktop app OAuth or Service Account JSON downloaded from Google Cloud.",
        CallbackLang::Ja => "JSON の内容が無効です。Google Cloud からダウンロードしたデスクトップ OAuth またはサービスアカウント JSON を指定してください。",
    };
    ("GDRIVE_INVALID_CLIENT", msg)
}

async fn handle_guide_request<FImport, FOAuth, FOAuthFut>(
    req: ParsedHttpRequest,
    port: u16,
    token: &str,
    theme: Option<&CallbackTheme>,
    is_android: bool,
    on_import: FImport,
    on_start_oauth: FOAuth,
) -> (GuideHttpResponse, bool)
where
    FImport: FnOnce(&str) -> Result<GDriveAuthStatus, String>,
    FOAuth: FnOnce() -> FOAuthFut,
    FOAuthFut: Future<Output = Result<String, String>>,
{
    let lang = CallbackLang::from_opt(theme.and_then(|t| t.locale.as_deref()));

    if !validate_host(&req.headers, port) {
        return (
            GuideHttpResponse::json_error("403 Forbidden", "FORBIDDEN", "Forbidden"),
            false,
        );
    }

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/") | ("GET", "/guide") => (
            GuideHttpResponse::html("200 OK", guide_html(token, theme, is_android)),
            true,
        ),
        ("POST", "/import") => {
            if !validate_mutation_headers(&req.headers, port, token) {
                return (
                    GuideHttpResponse::json_error("403 Forbidden", "FORBIDDEN", "Forbidden"),
                    false,
                );
            }
            if req.body.is_empty() || req.body.len() > MAX_GUIDE_BODY_BYTES {
                let (code, msg) = localize_import_error(lang, "GDRIVE_INVALID_CLIENT");
                return (
                    GuideHttpResponse::json_error("400 Bad Request", code, msg),
                    true,
                );
            }
            let Ok(raw_json) = std::str::from_utf8(&req.body) else {
                let (code, msg) = localize_import_error(lang, "GDRIVE_INVALID_CLIENT");
                return (
                    GuideHttpResponse::json_error("400 Bad Request", code, msg),
                    true,
                );
            };
            match on_import(raw_json) {
                Ok(status) => {
                    let payload = serde_json::json!({
                        "ok": true,
                        "authMode": status.auth_mode,
                        "clientIdHint": status.client_id_hint,
                        "accountEmail": status.account_email,
                    });
                    (GuideHttpResponse::json("200 OK", &payload), true)
                }
                Err(err) => {
                    let (code, msg) = localize_import_error(lang, &err);
                    (
                        GuideHttpResponse::json_error("400 Bad Request", code, msg),
                        true,
                    )
                }
            }
        }
        ("POST", "/start-oauth") => {
            if !validate_mutation_headers(&req.headers, port, token) {
                return (
                    GuideHttpResponse::json_error("403 Forbidden", "FORBIDDEN", "Forbidden"),
                    false,
                );
            }
            match on_start_oauth().await {
                Ok(auth_url) => {
                    let payload = serde_json::json!({
                        "ok": true,
                        "authUrl": auth_url,
                    });
                    (GuideHttpResponse::json("200 OK", &payload), true)
                }
                Err(err) => {
                    let (code, msg) = if err.starts_with("GDRIVE_INVALID_CLIENT") {
                        localize_import_error(lang, &err)
                    } else {
                        let fallback = match lang {
                            CallbackLang::Zh => "无法启动 Google 授权，请返回 HOMURA 重试。",
                            CallbackLang::En => "Unable to start Google authorization. Return to HOMURA and try again.",
                            CallbackLang::Ja => "Google 認証を開始できませんでした。HOMURA に戻って再試行してください。",
                        };
                        ("GDRIVE_OAUTH_FAILED", fallback)
                    };
                    (
                        GuideHttpResponse::json_error("400 Bad Request", code, msg),
                        true,
                    )
                }
            }
        }
        ("GET", _) | ("POST", _) => (
            GuideHttpResponse::json_error("404 Not Found", "NOT_FOUND", "Not found"),
            false,
        ),
        _ => (
            GuideHttpResponse::json_error("405 Method Not Allowed", "METHOD_NOT_ALLOWED", "Method not allowed"),
            false,
        ),
    }
}

struct GuideCopy {
    page_title: &'static str,
    subtitle: &'static str,
    progress_prefix: &'static str,
    step1_title: &'static str,
    step1_body: &'static str,
    step1_btn: &'static str,
    step2_title: &'static str,
    step2_body: &'static str,
    step2_btn: &'static str,
    step3_title: &'static str,
    step3_body: &'static str,
    step3_btn: &'static str,
    step4_title: &'static str,
    step4_body: &'static str,
    drop_title: &'static str,
    drop_hint: &'static str,
    pick_file: &'static str,
    paste_toggle: &'static str,
    paste_placeholder: &'static str,
    paste_submit: &'static str,
    uploading: &'static str,
    size_error: &'static str,
    network_error: &'static str,
    oauth_ok_title: &'static str,
    oauth_ok_desc: &'static str,
    oauth_start_btn: &'static str,
    oauth_starting: &'static str,
    sa_ok_title: &'static str,
    sa_ok_desc: &'static str,
    copy_email: &'static str,
    copied_email: &'static str,
    close_tab: &'static str,
    manual_close: &'static str,
    return_app: &'static str,
    reset_upload: &'static str,
    done_label: &'static str,
}

fn guide_copy(lang: CallbackLang) -> GuideCopy {
    match lang {
        CallbackLang::Zh => GuideCopy {
            page_title: "配置 Google Drive 凭据",
            subtitle: "按以下 4 步完成自建桌面应用客户端，并在本页直接拖入或粘贴 JSON 一键回传 HOMURA。",
            progress_prefix: "完成进度",
            step1_title: "开启 Google Drive API",
            step1_body: "打开后点击右上角 <span class=\"pill\">选择项目 / Select a project</span> 新建或选中项目，然后点击 <span class=\"pill\">启用 / Enable</span>。",
            step1_btn: "前往 Drive API",
            step2_title: "配置 OAuth 同意屏幕",
            step2_body: "个人账号选择 <span class=\"pill\">外部 / External</span> 并填写应用名称与邮箱。建议在 <span class=\"pill\">测试用户 / Test users</span> 添加自己，或点击 <span class=\"pill\">发布应用 / Publish app</span> 避免 7 天过期。",
            step2_btn: "前往 OAuth 受众",
            step3_title: "创建桌面应用客户端并下载 JSON",
            step3_body: "应用类型务必选 <span class=\"pill\">桌面应用 / Desktop app</span>（切勿选 Web 应用），点击 <span class=\"pill\">创建 / Create</span> 后在弹窗中点击 <span class=\"pill\">下载 JSON / Download JSON</span>。",
            step3_btn: "前往创建客户端",
            step4_title: "回传 JSON 到 HOMURA",
            step4_body: "将刚下载的 <code>client_secret_*.json</code> 直接拖到下方区域、点击选取，或展开粘贴框提交（同样支持个人服务账号 JSON）。",
            drop_title: "拖拽 JSON 文件到这里",
            drop_hint: "仅发送到本机 127.0.0.1 回环端口，不会上传第三方服务器（上限 32 KiB）",
            pick_file: "选择 JSON 文件",
            paste_toggle: "或者直接粘贴 JSON 文本",
            paste_placeholder: "粘贴 client_secret_*.json 或服务账号 JSON 内容…",
            paste_submit: "回传给 HOMURA",
            uploading: "正在校验并回传…",
            size_error: "文件过大，请确认选择的是 Google Cloud 下载的凭据 JSON（上限 32 KiB）。",
            network_error: "无法连接到 HOMURA 本地向导服务，请确认应用仍在运行或重新从设置打开向导。",
            oauth_ok_title: "凭据已安全回传 HOMURA",
            oauth_ok_desc: "已保存桌面应用 OAuth 配置，现在可直接从当前标签页继续登录 Google 完成授权。",
            oauth_start_btn: "立即登录 Google 授权",
            oauth_starting: "正在跳转 Google…",
            sa_ok_title: "服务账号已回传并就绪",
            sa_ok_desc: "请在 Google Drive 中将书库文件夹共享（查看者权限）给下方邮箱，然后返回 HOMURA 刷新书目。",
            copy_email: "复制邮箱",
            copied_email: "已复制",
            close_tab: "关闭标签页",
            manual_close: "请手动关闭此标签页",
            return_app: "返回 HOMURA",
            reset_upload: "重新上传其他 JSON",
            done_label: "标记已完成",
        },
        CallbackLang::En => GuideCopy {
            page_title: "Set up Google Drive credentials",
            subtitle: "Follow these 4 steps to create your own Desktop OAuth client, then drop or paste the JSON here to send it straight to HOMURA.",
            progress_prefix: "Progress",
            step1_title: "Enable Google Drive API",
            step1_body: "Click <span class=\"pill\">Select a project / 选择项目</span> to create or pick a project, then click <span class=\"pill\">Enable / 启用</span>.",
            step1_btn: "Open Drive API",
            step2_title: "Configure OAuth consent screen",
            step2_body: "Choose <span class=\"pill\">External / 外部</span> and fill in the app name and email. Add yourself under <span class=\"pill\">Test users / 测试用户</span>, or click <span class=\"pill\">Publish app / 发布应用</span> to avoid 7-day token expiry.",
            step2_btn: "Open OAuth Audience",
            step3_title: "Create a Desktop app client & download JSON",
            step3_body: "Make sure Application type is <span class=\"pill\">Desktop app / 桌面应用</span> (not Web app), click <span class=\"pill\">Create / 创建</span>, then click <span class=\"pill\">Download JSON / 下载 JSON</span>.",
            step3_btn: "Open Client Creation",
            step4_title: "Send JSON to HOMURA",
            step4_body: "Drop the downloaded <code>client_secret_*.json</code> below, choose the file, or paste its contents (Service Account JSON is also supported).",
            drop_title: "Drop JSON file here",
            drop_hint: "Sent only to local 127.0.0.1 loopback — never uploaded to any third-party server (max 32 KiB)",
            pick_file: "Choose JSON file",
            paste_toggle: "Or paste JSON text",
            paste_placeholder: "Paste client_secret_*.json or Service Account JSON…",
            paste_submit: "Send to HOMURA",
            uploading: "Validating and sending…",
            size_error: "File is too large. Please select the credential JSON downloaded from Google Cloud (max 32 KiB).",
            network_error: "Could not reach the local HOMURA guide server. Ensure the app is still running or reopen the guide from Settings.",
            oauth_ok_title: "Credentials sent to HOMURA",
            oauth_ok_desc: "Your Desktop OAuth configuration is saved. You can sign in to Google right from this tab to finish connecting.",
            oauth_start_btn: "Sign in to Google now",
            oauth_starting: "Redirecting to Google…",
            sa_ok_title: "Service account ready",
            sa_ok_desc: "Share your book folder in Google Drive (Viewer access) with the email below, then return to HOMURA and refresh.",
            copy_email: "Copy email",
            copied_email: "Copied",
            close_tab: "Close tab",
            manual_close: "Please close this tab manually",
            return_app: "Return to HOMURA",
            reset_upload: "Upload a different JSON",
            done_label: "Mark step done",
        },
        CallbackLang::Ja => GuideCopy {
            page_title: "Google Drive 資格情報を設定",
            subtitle: "次の 4 ステップでデスクトップ OAuth クライアントを作成し、このページで JSON をドロップまたは貼り付けて HOMURA に直接送信します。",
            progress_prefix: "進捗",
            step1_title: "Google Drive API を有効化",
            step1_body: "<span class=\"pill\">プロジェクトを選択 / Select a project</span> で作成または選択し、<span class=\"pill\">有効にする / Enable</span> を押します。",
            step1_btn: "Drive API を開く",
            step2_title: "OAuth 同意画面を設定",
            step2_body: "<span class=\"pill\">外部 / External</span> を選択し、アプリ名とメールを入力します。<span class=\"pill\">テストユーザー / Test users</span> に自分を追加するか、<span class=\"pill\">アプリを公開 / Publish app</span> を押すと 7 日ごとの期限切れを防げます。",
            step2_btn: "OAuth 対象を開く",
            step3_title: "デスクトップアプリを作成して JSON を取得",
            step3_body: "種類は必ず <span class=\"pill\">デスクトップ アプリ / Desktop app</span> を選び（ウェブは不可）、<span class=\"pill\">作成 / Create</span> の後に <span class=\"pill\">JSON をダウンロード / Download JSON</span> を押します。",
            step3_btn: "クライアント作成を開く",
            step4_title: "JSON を HOMURA に送信",
            step4_body: "取得した <code>client_secret_*.json</code> を下にドロップするか、ファイル選択または貼り付けで送信してください（サービスアカウント JSON も対応）。",
            drop_title: "ここに JSON ファイルをドロップ",
            drop_hint: "ローカルの 127.0.0.1 にのみ送信され、外部サーバーへはアップロードされません（上限 32 KiB）",
            pick_file: "JSON ファイルを選択",
            paste_toggle: "または JSON テキストを貼り付け",
            paste_placeholder: "client_secret_*.json またはサービスアカウント JSON を貼り付け…",
            paste_submit: "HOMURA に送信",
            uploading: "検証して送信中…",
            size_error: "ファイルが大きすぎます。Google Cloud から取得した資格情報 JSON を選択してください（上限 32 KiB）。",
            network_error: "HOMURA のローカルガイドサーバーに接続できません。アプリが起動中か確認し、設定から開き直してください。",
            oauth_ok_title: "資格情報を HOMURA に送信しました",
            oauth_ok_desc: "デスクトップ OAuth 設定を保存しました。このタブからそのまま Google にログインして連携を完了できます。",
            oauth_start_btn: "今すぐ Google でログイン",
            oauth_starting: "Google に移動中…",
            sa_ok_title: "サービスアカウントの準備完了",
            sa_ok_desc: "Google Drive で書籍フォルダを下のメール（閲覧者権限）に共有し、HOMURA に戻って更新してください。",
            copy_email: "メールをコピー",
            copied_email: "コピーしました",
            close_tab: "タブを閉じる",
            manual_close: "このタブを手動で閉じてください",
            return_app: "HOMURA に戻る",
            reset_upload: "別の JSON を送信",
            done_label: "完了にする",
        },
    }
}

pub(crate) fn guide_html(
    token: &str,
    theme: Option<&CallbackTheme>,
    is_android: bool,
) -> String {
    let lang = CallbackLang::from_opt(theme.and_then(|t| t.locale.as_deref()));
    let copy = guide_copy(lang);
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

    let favicon_hex = primary.trim_start_matches('#');
    let flower_path = FLOWER_PATH;
    let secondary_action_html = if is_android {
        format!(
            "<a class=\"btn is-tonal\" href=\"{scheme}\">{label}</a>",
            scheme = ANDROID_RETURN_SCHEME,
            label = html_escape(copy.return_app),
        )
    } else {
        format!(
            "<button type=\"button\" class=\"btn is-tonal\" data-close-tab>{label}</button>",
            label = html_escape(copy.close_tab),
        )
    };

    let js_cfg = serde_json::json!({
        "token": token,
        "maxBytes": MAX_GUIDE_BODY_BYTES,
        "uploading": copy.uploading,
        "sizeError": copy.size_error,
        "networkError": copy.network_error,
        "oauthOkTitle": copy.oauth_ok_title,
        "oauthOkDesc": copy.oauth_ok_desc,
        "oauthStartBtn": copy.oauth_start_btn,
        "oauthStarting": copy.oauth_starting,
        "saOkTitle": copy.sa_ok_title,
        "saOkDesc": copy.sa_ok_desc,
        "copyEmail": copy.copy_email,
        "copiedEmail": copy.copied_email,
        "manualClose": copy.manual_close,
        "progressPrefix": copy.progress_prefix,
    });
    let js_cfg_str = serde_json::to_string(&js_cfg).unwrap_or_else(|_| "{}".to_string());

    format!(
        r##"<!doctype html><html lang="{html_lang}"{data_mode_attr}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>HOMURA · {page_title}</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 200'%3E%3Cpath fill='%23{favicon_hex}' d='{flower_path}'/%3E%3C/svg%3E"><style>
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
  --deco-opacity:.22;
  --card-border:transparent;
  --card-shadow:0 1px 2px -1px rgba(27,27,31,.06),0 8px 24px -8px rgba(27,27,31,.08);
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
    --deco-opacity:.1;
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
  --deco-opacity:.1;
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
  padding:28px 18px 48px;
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
.shell{{
  position:relative;
  z-index:1;
  width:100%;
  max-width:720px;
  margin:0 auto;
  display:grid;
  gap:14px;
}}
.hero{{
  padding:24px 24px 20px;
  border-radius:28px;
  background:var(--surface);
  border:1px solid var(--card-border);
  box-shadow:var(--card-shadow);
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
}}
.eyebrow-dot{{
  width:7px;
  height:7px;
  border-radius:50%;
  background:var(--primary);
}}
h1{{
  margin:14px 0 8px;
  font-size:clamp(22px,4vw,26px);
  line-height:1.25;
  font-weight:700;
  letter-spacing:-.01em;
}}
.subtitle{{
  margin:0;
  font-size:14px;
  line-height:1.65;
  color:var(--on-surface-variant);
}}
.progress-wrap{{
  margin-top:16px;
  display:grid;
  gap:8px;
}}
.progress-meta{{
  display:flex;
  justify-content:space-between;
  font-size:12px;
  font-weight:600;
  color:var(--on-surface-variant);
}}
.progress-track{{
  height:8px;
  border-radius:999px;
  background:var(--surface-low);
  overflow:hidden;
}}
.progress-fill{{
  height:100%;
  width:0%;
  border-radius:999px;
  background:var(--primary);
  transition:width 220ms ease;
}}
.step-card{{
  padding:18px 20px;
  border-radius:24px;
  background:var(--surface);
  border:1px solid var(--card-border);
  box-shadow:var(--card-shadow);
  display:grid;
  gap:12px;
  transition:border-color 180ms ease,opacity 180ms ease;
}}
.step-card.is-done{{
  border-color:color-mix(in oklab,var(--primary) 42%,transparent);
}}
.step-head{{
  display:flex;
  align-items:flex-start;
  gap:12px;
}}
.step-check{{
  flex:none;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  margin-top:2px;
  cursor:pointer;
}}
.step-check input{{
  width:18px;
  height:18px;
  accent-color:var(--primary);
  cursor:pointer;
}}
.step-num{{
  flex:none;
  display:grid;
  place-items:center;
  width:28px;
  height:28px;
  border-radius:999px;
  background:var(--primary-container);
  color:var(--on-primary-container);
  font-size:13px;
  font-weight:700;
}}
.step-card.is-done .step-num{{
  background:var(--primary);
  color:var(--on-primary);
}}
.step-copy{{
  flex:1;
  min-width:0;
  display:grid;
  gap:6px;
}}
.step-copy h2{{
  margin:0;
  font-size:15.5px;
  line-height:1.35;
  font-weight:650;
}}
.step-copy p{{
  margin:0;
  font-size:13.5px;
  line-height:1.65;
  color:var(--on-surface-variant);
}}
.pill{{
  display:inline-block;
  padding:1px 7px;
  border-radius:8px;
  background:var(--surface-low);
  border:1px solid color-mix(in oklab,var(--outline-variant) 70%,transparent);
  color:var(--on-surface);
  font-size:12px;
  font-weight:600;
}}
code{{
  padding:1px 6px;
  border-radius:6px;
  background:var(--surface-low);
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  font-size:12.5px;
}}
.step-actions{{
  display:flex;
  flex-wrap:wrap;
  justify-content:flex-end;
  gap:8px;
}}
.btn{{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:6px;
  min-height:40px;
  padding:0 18px;
  border:0;
  border-radius:999px;
  font:inherit;
  font-size:13.5px;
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
.btn.is-text{{
  background:transparent;
  color:var(--primary);
  padding:0 12px;
}}
.btn:hover:not(:disabled){{filter:brightness(.96);}}
.btn:active:not(:disabled){{transform:scale(.97);}}
.btn:disabled{{opacity:.58;cursor:default;}}
.btn:focus-visible{{outline:2px solid var(--primary);outline-offset:2px;}}
.dropzone{{
  display:grid;
  justify-items:center;
  gap:10px;
  padding:28px 18px;
  border-radius:20px;
  border:2px dashed color-mix(in oklab,var(--outline-variant) 90%,transparent);
  background:var(--surface-low);
  text-align:center;
  cursor:pointer;
  transition:border-color 160ms ease,background-color 160ms ease;
}}
.dropzone.is-drag{{
  border-color:var(--primary);
  background:color-mix(in oklab,var(--primary-container) 45%,var(--surface-low));
}}
.dropzone-title{{
  font-size:15px;
  font-weight:650;
}}
.dropzone-hint{{
  margin:0;
  max-width:46ch;
  font-size:12px;
  line-height:1.5;
  color:var(--on-surface-variant);
}}
.drop-icon{{
  width:36px;
  height:36px;
  color:var(--primary);
}}
details.paste-box{{
  border-radius:16px;
  background:var(--surface-low);
  padding:10px 14px;
}}
details.paste-box summary{{
  cursor:pointer;
  font-size:13px;
  font-weight:600;
  color:var(--primary);
  list-style:none;
}}
details.paste-box summary::-webkit-details-marker{{display:none;}}
.paste-body{{
  margin-top:10px;
  display:grid;
  gap:10px;
}}
.paste-input{{
  width:100%;
  min-height:120px;
  padding:10px 12px;
  border-radius:12px;
  border:1px solid color-mix(in oklab,var(--outline-variant) 90%,transparent);
  background:var(--surface);
  color:var(--on-surface);
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  font-size:13px;
  line-height:1.5;
  resize:vertical;
}}
.paste-input:focus-visible{{outline:2px solid var(--primary);outline-offset:1px;}}
.status-msg{{
  padding:10px 14px;
  border-radius:14px;
  font-size:13px;
  line-height:1.5;
}}
.status-msg.is-err{{
  background:var(--err-container);
  color:var(--on-err-container);
}}
.status-msg.is-info{{
  background:var(--surface-low);
  color:var(--on-surface-variant);
}}
.result-card{{
  display:grid;
  justify-items:center;
  gap:12px;
  padding:20px 18px;
  border-radius:20px;
  background:color-mix(in oklab,var(--primary-container) 34%,var(--surface));
  text-align:center;
}}
.result-badge{{
  display:grid;
  place-items:center;
  width:52px;
  height:52px;
  border-radius:50%;
  background:var(--primary-container);
  color:var(--on-primary-container);
}}
.result-card h3{{
  margin:0;
  font-size:18px;
  font-weight:700;
}}
.result-card p{{
  margin:0;
  max-width:46ch;
  font-size:13.5px;
  line-height:1.6;
  color:var(--on-surface-variant);
}}
.info-chip{{
  max-width:100%;
  padding:6px 12px;
  border-radius:999px;
  background:var(--surface);
  border:1px solid color-mix(in oklab,var(--outline-variant) 70%,transparent);
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  font-size:12px;
  overflow-wrap:anywhere;
  user-select:all;
}}
.result-actions{{
  display:flex;
  flex-wrap:wrap;
  justify-content:center;
  gap:10px;
  margin-top:4px;
}}
[hidden]{{display:none !important;}}
@media (max-width:520px){{
  body{{padding:16px 12px 36px;}}
  .hero,.step-card{{padding:16px;border-radius:20px;}}
  .paste-input{{font-size:16px;}}
}}
@media (prefers-reduced-motion:reduce){{
  .progress-fill,.step-card,.btn,.dropzone{{transition:none;}}
}}
</style></head><body>
<div class="bg-deco" aria-hidden="true"><svg class="deco-shape deco-cloud" viewBox="0 0 200 200"><path d="{flower_path}"/></svg><svg class="deco-shape deco-flower" viewBox="0 0 200 200"><path d="{flower_path}"/></svg></div>
<main class="shell">
  <header class="hero">
    <div class="eyebrow"><span class="eyebrow-dot" aria-hidden="true"></span><span>HOMURA × Google Drive</span></div>
    <h1>{page_title}</h1>
    <p class="subtitle">{subtitle}</p>
    <div class="progress-wrap">
      <div class="progress-meta"><span id="progress-label">{progress_prefix}</span><span id="progress-count">0 / 4</span></div>
      <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="4" aria-valuenow="0" id="progress-bar"><div class="progress-fill" id="progress-fill"></div></div>
    </div>
  </header>

  <section class="step-card" data-step="1">
    <div class="step-head">
      <label class="step-check" aria-label="{done_label} 1"><input type="checkbox" data-check="1"></label>
      <span class="step-num">1</span>
      <div class="step-copy">
        <h2>{step1_title}</h2>
        <p>{step1_body}</p>
      </div>
    </div>
    <div class="step-actions">
      <a class="btn is-tonal" href="{drive_api_url}" target="_blank" rel="noopener noreferrer" data-ext="1">{step1_btn} ↗</a>
    </div>
  </section>

  <section class="step-card" data-step="2">
    <div class="step-head">
      <label class="step-check" aria-label="{done_label} 2"><input type="checkbox" data-check="2"></label>
      <span class="step-num">2</span>
      <div class="step-copy">
        <h2>{step2_title}</h2>
        <p>{step2_body}</p>
      </div>
    </div>
    <div class="step-actions">
      <a class="btn is-tonal" href="{oauth_audience_url}" target="_blank" rel="noopener noreferrer" data-ext="2">{step2_btn} ↗</a>
    </div>
  </section>

  <section class="step-card" data-step="3">
    <div class="step-head">
      <label class="step-check" aria-label="{done_label} 3"><input type="checkbox" data-check="3"></label>
      <span class="step-num">3</span>
      <div class="step-copy">
        <h2>{step3_title}</h2>
        <p>{step3_body}</p>
      </div>
    </div>
    <div class="step-actions">
      <a class="btn is-tonal" href="{oauth_client_url}" target="_blank" rel="noopener noreferrer" data-ext="3">{step3_btn} ↗</a>
    </div>
  </section>

  <section class="step-card" data-step="4">
    <div class="step-head">
      <label class="step-check" aria-label="{done_label} 4"><input type="checkbox" data-check="4"></label>
      <span class="step-num">4</span>
      <div class="step-copy">
        <h2>{step4_title}</h2>
        <p>{step4_body}</p>
      </div>
    </div>

    <div id="upload-panel" class="upload-panel" style="display:grid;gap:12px;">
      <input type="file" id="json-file" accept=".json,application/json" hidden>
      <div class="dropzone" id="dropzone" role="button" tabindex="0">
        <svg class="drop-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M20 16v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2"/></svg>
        <div class="dropzone-title">{drop_title}</div>
        <p class="dropzone-hint">{drop_hint}</p>
        <button type="button" class="btn is-primary" id="pick-btn">{pick_file}</button>
      </div>

      <details class="paste-box">
        <summary>{paste_toggle}</summary>
        <div class="paste-body">
          <textarea id="paste-input" class="paste-input" placeholder="{paste_placeholder}" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
          <div style="display:flex;justify-content:flex-end;">
            <button type="button" class="btn is-tonal" id="paste-submit">{paste_submit}</button>
          </div>
        </div>
      </details>

      <div id="status-msg" class="status-msg is-info" role="alert" hidden></div>
    </div>

    <div id="result-card" class="result-card" hidden>
      <div class="result-badge" aria-hidden="true">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 12.5 10 17l8.5-9.5"/></svg>
      </div>
      <h3 id="result-title"></h3>
      <p id="result-desc"></p>
      <div id="result-chip" class="info-chip" hidden></div>
      <div class="result-actions">
        <button type="button" class="btn is-primary" id="oauth-btn" hidden>{oauth_start_btn}</button>
        <button type="button" class="btn is-primary" id="copy-btn" hidden>{copy_email}</button>
        {secondary_action_html}
      </div>
      <button type="button" class="btn is-text" id="reset-btn">{reset_upload}</button>
    </div>
  </section>
</main>
<script>
(function(){{
  var CFG={js_cfg};
  var checks=[1,2,3,4].map(function(n){{return document.querySelector('[data-check="'+n+'"]');}});
  var progressFill=document.getElementById('progress-fill');
  var progressCount=document.getElementById('progress-count');
  var progressBar=document.getElementById('progress-bar');
  var uploadPanel=document.getElementById('upload-panel');
  var resultCard=document.getElementById('result-card');
  var resultTitle=document.getElementById('result-title');
  var resultDesc=document.getElementById('result-desc');
  var resultChip=document.getElementById('result-chip');
  var oauthBtn=document.getElementById('oauth-btn');
  var copyBtn=document.getElementById('copy-btn');
  var resetBtn=document.getElementById('reset-btn');
  var statusMsg=document.getElementById('status-msg');
  var dropzone=document.getElementById('dropzone');
  var fileInput=document.getElementById('json-file');
  var pickBtn=document.getElementById('pick-btn');
  var pasteInput=document.getElementById('paste-input');
  var pasteSubmit=document.getElementById('paste-submit');
  var busy=false;
  var currentEmail='';

  function updateProgress(){{
    var done=0;
    checks.forEach(function(cb,idx){{
      var card=document.querySelector('[data-step="'+(idx+1)+'"]');
      if(cb&&cb.checked){{done++;if(card)card.classList.add('is-done');}}
      else if(card){{card.classList.remove('is-done');}}
    }});
    progressCount.textContent=done+' / 4';
    progressFill.style.width=(done*25)+'%';
    progressBar.setAttribute('aria-valuenow',String(done));
  }}

  checks.forEach(function(cb){{if(cb)cb.addEventListener('change',updateProgress);}});
  document.querySelectorAll('[data-ext]').forEach(function(link){{
    link.addEventListener('click',function(){{
      var n=Number(link.getAttribute('data-ext'));
      if(n>=1&&n<=3&&checks[n-1]&&!checks[n-1].checked){{
        checks[n-1].checked=true;
        updateProgress();
      }}
    }});
  }});

  function showStatus(text,isError){{
    statusMsg.textContent=text;
    statusMsg.className='status-msg '+(isError?'is-err':'is-info');
    statusMsg.hidden=false;
  }}

  function clearStatus(){{statusMsg.hidden=true;statusMsg.textContent='';}}

  function setBusy(v){{
    busy=v;
    pickBtn.disabled=v;
    pasteSubmit.disabled=v;
    if(v)showStatus(CFG.uploading,false);
  }}

  function showResult(data){{
    uploadPanel.hidden=true;
    resultCard.hidden=false;
    checks[3].checked=true;
    updateProgress();
    if(data.authMode==='service_account'){{
      resultTitle.textContent=CFG.saOkTitle;
      resultDesc.textContent=CFG.saOkDesc;
      currentEmail=data.accountEmail||'';
      resultChip.textContent=currentEmail;
      resultChip.hidden=!currentEmail;
      copyBtn.hidden=!currentEmail;
      copyBtn.textContent=CFG.copyEmail;
      oauthBtn.hidden=true;
    }}else{{
      resultTitle.textContent=CFG.oauthOkTitle;
      resultDesc.textContent=CFG.oauthOkDesc;
      resultChip.textContent=data.clientIdHint||'';
      resultChip.hidden=!data.clientIdHint;
      oauthBtn.hidden=false;
      oauthBtn.disabled=false;
      oauthBtn.textContent=CFG.oauthStartBtn;
      copyBtn.hidden=true;
    }}
  }}

  function submitJson(raw){{
    if(busy)return;
    var text=(raw||'').trim();
    if(!text)return;
    var byteLen=typeof TextEncoder!=='undefined'?new TextEncoder().encode(text).length:text.length;
    if(byteLen>CFG.maxBytes){{showStatus(CFG.sizeError,true);return;}}
    setBusy(true);
    fetch('/import',{{
      method:'POST',
      headers:{{'Content-Type':'application/json','X-Homura-Token':CFG.token}},
      body:text
    }}).then(function(res){{
      return res.json().catch(function(){{return {{ok:false}};}}).then(function(data){{
        if(!res.ok||!data.ok){{
          showStatus(data.message||CFG.networkError,true);
          return;
        }}
        clearStatus();
        showResult(data);
      }});
    }}).catch(function(){{
      showStatus(CFG.networkError,true);
    }}).finally(function(){{
      busy=false;
      pickBtn.disabled=false;
      pasteSubmit.disabled=false;
    }});
  }}

  function handleFile(file){{
    if(!file)return;
    if(file.size>CFG.maxBytes){{showStatus(CFG.sizeError,true);return;}}
    file.text().then(submitJson).catch(function(){{showStatus(CFG.sizeError,true);}});
  }}

  pickBtn.addEventListener('click',function(e){{e.stopPropagation();fileInput.click();}});
  dropzone.addEventListener('click',function(){{if(!busy)fileInput.click();}});
  dropzone.addEventListener('keydown',function(e){{if((e.key==='Enter'||e.key===' ')&&!busy){{e.preventDefault();fileInput.click();}}}});
  fileInput.addEventListener('change',function(){{
    var f=fileInput.files&&fileInput.files[0];
    fileInput.value='';
    handleFile(f);
  }});
  ['dragenter','dragover'].forEach(function(ev){{
    dropzone.addEventListener(ev,function(e){{e.preventDefault();dropzone.classList.add('is-drag');}});
  }});
  ['dragleave','drop'].forEach(function(ev){{
    dropzone.addEventListener(ev,function(e){{e.preventDefault();dropzone.classList.remove('is-drag');}});
  }});
  dropzone.addEventListener('drop',function(e){{
    var f=e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0];
    handleFile(f);
  }});

  pasteSubmit.addEventListener('click',function(){{submitJson(pasteInput.value);}});

  oauthBtn.addEventListener('click',function(){{
    oauthBtn.disabled=true;
    oauthBtn.textContent=CFG.oauthStarting;
    fetch('/start-oauth',{{
      method:'POST',
      headers:{{'X-Homura-Token':CFG.token}}
    }}).then(function(res){{
      return res.json().catch(function(){{return {{ok:false}};}}).then(function(data){{
        if(!res.ok||!data.ok||!data.authUrl){{
          oauthBtn.disabled=false;
          oauthBtn.textContent=CFG.oauthStartBtn;
          resultDesc.textContent=data.message||CFG.networkError;
          return;
        }}
        window.location.href=data.authUrl;
      }});
    }}).catch(function(){{
      oauthBtn.disabled=false;
      oauthBtn.textContent=CFG.oauthStartBtn;
      resultDesc.textContent=CFG.networkError;
    }});
  }});

  copyBtn.addEventListener('click',function(){{
    if(!currentEmail)return;
    var done=function(){{copyBtn.textContent=CFG.copiedEmail;setTimeout(function(){{copyBtn.textContent=CFG.copyEmail;}},1800);}};
    if(navigator.clipboard&&navigator.clipboard.writeText){{
      navigator.clipboard.writeText(currentEmail).then(done).catch(function(){{}});
    }}
  }});

  resetBtn.addEventListener('click',function(){{
    resultCard.hidden=true;
    uploadPanel.hidden=false;
    clearStatus();
  }});

  document.querySelectorAll('[data-close-tab]').forEach(function(btn){{
    btn.addEventListener('click',function(){{
      try{{window.close();}}catch(e){{}}
      setTimeout(function(){{btn.textContent=CFG.manualClose;btn.disabled=true;}},180);
    }});
  }});
}})();
</script></body></html>"##,
        html_lang = lang.html_lang(),
        data_mode_attr = data_mode_attr,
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
        page_title = html_escape(copy.page_title),
        subtitle = html_escape(copy.subtitle),
        progress_prefix = html_escape(copy.progress_prefix),
        done_label = html_escape(copy.done_label),
        step1_title = html_escape(copy.step1_title),
        step1_body = copy.step1_body,
        step1_btn = html_escape(copy.step1_btn),
        drive_api_url = DRIVE_API_URL,
        step2_title = html_escape(copy.step2_title),
        step2_body = copy.step2_body,
        step2_btn = html_escape(copy.step2_btn),
        oauth_audience_url = OAUTH_AUDIENCE_URL,
        step3_title = html_escape(copy.step3_title),
        step3_body = copy.step3_body,
        step3_btn = html_escape(copy.step3_btn),
        oauth_client_url = OAUTH_CLIENT_URL,
        step4_title = html_escape(copy.step4_title),
        step4_body = copy.step4_body,
        drop_title = html_escape(copy.drop_title),
        drop_hint = html_escape(copy.drop_hint),
        pick_file = html_escape(copy.pick_file),
        paste_toggle = html_escape(copy.paste_toggle),
        paste_placeholder = html_escape(copy.paste_placeholder),
        paste_submit = html_escape(copy.paste_submit),
        oauth_start_btn = html_escape(copy.oauth_start_btn),
        copy_email = html_escape(copy.copy_email),
        secondary_action_html = secondary_action_html,
        reset_upload = html_escape(copy.reset_upload),
        js_cfg = js_cfg_str,
    )
}

#[tauri::command]
pub async fn gdrive_start_guide(
    app: AppHandle,
    state: tauri::State<'_, GDriveState>,
    theme: Option<CallbackTheme>,
) -> Result<GDriveGuideStart, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "GDRIVE_GUIDE_BIND_FAILED: 无法启动本地向导服务".to_string())?;
    let port = listener
        .local_addr()
        .map_err(|_| "GDRIVE_GUIDE_BIND_FAILED: 无法启动本地向导服务".to_string())?
        .port();
    let token = generate_random_urlsafe(32)?;
    let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    state.replace_guide_cancel(Some(cancel_tx));

    let guide_url = format!("http://127.0.0.1:{port}/guide");
    let app_handle = app.clone();
    let guide_theme = theme;
    let is_android = cfg!(target_os = "android");

    tauri::async_runtime::spawn(async move {
        let mut idle_deadline = Instant::now() + GUIDE_IDLE_TIMEOUT;
        let max_deadline = Instant::now() + GUIDE_MAX_LIFETIME;

        loop {
            if cancel_rx.try_recv().is_ok() {
                return;
            }
            let now = Instant::now();
            if now >= idle_deadline || now >= max_deadline {
                return;
            }
            let Ok(accepted) = tokio::time::timeout(Duration::from_millis(150), listener.accept()).await else {
                continue;
            };
            let Ok((mut stream, _)) = accepted else {
                continue;
            };
            let req = match read_http_request(&mut stream).await {
                Ok(req) => req,
                Err(ReadRequestError::Empty) => continue,
                Err(ReadRequestError::TooLarge) => {
                    let resp = GuideHttpResponse::json_error(
                        "413 Payload Too Large",
                        "PAYLOAD_TOO_LARGE",
                        "Payload exceeds 32 KiB",
                    );
                    write_guide_response(&mut stream, &resp).await;
                    continue;
                }
                Err(ReadRequestError::BadRequest) => {
                    let resp = GuideHttpResponse::json_error(
                        "400 Bad Request",
                        "BAD_REQUEST",
                        "Invalid request",
                    );
                    write_guide_response(&mut stream, &resp).await;
                    continue;
                }
            };

            let app_for_import = app_handle.clone();
            let app_for_oauth = app_handle.clone();
            let theme_for_oauth = guide_theme.clone();
            let (resp, touch_idle) = handle_guide_request(
                req,
                port,
                &token,
                guide_theme.as_ref(),
                is_android,
                move |raw_json| {
                    let gdrive_state = app_for_import.state::<GDriveState>();
                    let status = apply_imported_client_json(&app_for_import, &gdrive_state, raw_json)?;
                    let _ = app_for_import.emit(GDRIVE_STATUS_UPDATED_EVENT, &status);
                    Ok(status)
                },
                move || async move {
                    let gdrive_state = app_for_oauth.state::<GDriveState>();
                    let started = start_oauth_session(
                        app_for_oauth.clone(),
                        &gdrive_state,
                        theme_for_oauth,
                    )
                    .await?;
                    Ok(started.auth_url)
                },
            )
            .await;

            if touch_idle {
                idle_deadline = Instant::now() + GUIDE_IDLE_TIMEOUT;
            }
            write_guide_response(&mut stream, &resp).await;
        }
    });

    Ok(GDriveGuideStart {
        guide_url,
        session_id,
    })
}

#[tauri::command]
pub async fn gdrive_stop_guide(state: tauri::State<'_, GDriveState>) -> Result<(), String> {
    state.stop_guide();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gdrive_oauth::{parse_imported_json, status_from_creds, ImportedGoogleJson, StoredGDriveCredentials, AUTH_MODE_OAUTH};

    async fn send_raw_http(port: u16, request: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        stream.flush().await.unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.unwrap();
        String::from_utf8_lossy(&buf).to_string()
    }

    #[test]
    fn gdrive_guide_html_renders_theme_locales_bilingual_labels_and_platforms() {
        let theme = CallbackTheme {
            locale: Some("en".into()),
            mode: Some("pure-black".into()),
            primary: Some("#0066AD".into()),
            primary_container: Some("red;evil".into()),
            ..Default::default()
        };
        let en_desktop = guide_html("tok_secret_123", Some(&theme), false);
        assert!(en_desktop.contains("lang=\"en\""));
        assert!(en_desktop.contains("data-mode=\"dark\" data-black=\"pure\""));
        assert!(en_desktop.contains("--primary:#0066AD;"));
        assert!(en_desktop.contains("--primary-container:#E3DCFF;"));
        assert!(en_desktop.contains("tok_secret_123"));
        assert!(en_desktop.contains("Desktop app / 桌面应用"));
        assert!(en_desktop.contains("Close tab"));
        assert!(!en_desktop.contains("com.homura.reader://"));

        let zh_android = guide_html("tok_zh", None, true);
        assert!(zh_android.contains("lang=\"zh-CN\""));
        assert!(zh_android.contains("启用 / Enable"));
        assert!(zh_android.contains("com.homura.reader://oauth-done"));
        assert!(zh_android.contains("返回 HOMURA"));

        let ja_theme = CallbackTheme {
            locale: Some("ja".into()),
            ..Default::default()
        };
        let ja_html = guide_html("tok_ja", Some(&ja_theme), false);
        assert!(ja_html.contains("lang=\"ja\""));
        assert!(ja_html.contains("デスクトップ アプリ / Desktop app"));
    }

    #[test]
    fn gdrive_guide_server_enforces_security_and_imports_json() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = "test-session-token-0123456789abcdef".to_string();
        let (done_tx, mut done_rx) = oneshot::channel::<()>();

        let server_token = token.clone();
        let server = tokio::spawn(async move {
            loop {
                if done_rx.try_recv().is_ok() {
                    break;
                }
                let Ok(accepted) = tokio::time::timeout(Duration::from_millis(50), listener.accept()).await else {
                    continue;
                };
                let Ok((mut stream, _)) = accepted else {
                    continue;
                };
                let req = match read_http_request(&mut stream).await {
                    Ok(req) => req,
                    Err(ReadRequestError::TooLarge) => {
                        let resp = GuideHttpResponse::json_error("413 Payload Too Large", "PAYLOAD_TOO_LARGE", "too large");
                        write_guide_response(&mut stream, &resp).await;
                        continue;
                    }
                    Err(_) => {
                        let resp = GuideHttpResponse::json_error("400 Bad Request", "BAD_REQUEST", "bad request");
                        write_guide_response(&mut stream, &resp).await;
                        continue;
                    }
                };
                let (resp, _) = handle_guide_request(
                    req,
                    port,
                    &server_token,
                    None,
                    false,
                    |raw| match parse_imported_json(raw)? {
                        ImportedGoogleJson::OAuthDesktop { client_id, client_secret } => {
                            let creds = StoredGDriveCredentials {
                                auth_mode: AUTH_MODE_OAUTH.into(),
                                client_id,
                                client_secret,
                                ..Default::default()
                            };
                            Ok(status_from_creds(Some(&creds), false))
                        }
                        ImportedGoogleJson::ServiceAccount { client_email, private_key, .. } => {
                            let creds = StoredGDriveCredentials {
                                auth_mode: "service_account".into(),
                                service_account_email: Some(client_email.clone()),
                                service_account_private_key: Some(private_key),
                                account_email: Some(client_email),
                                ..Default::default()
                            };
                            Ok(status_from_creds(Some(&creds), false))
                        }
                    },
                    || async { Ok("https://accounts.google.com/o/oauth2/v2/auth?test=1".to_string()) },
                )
                .await;
                write_guide_response(&mut stream, &resp).await;
            }
        });

        // 1. GET /guide 返回 200 及安全响应头
        let get_resp = send_raw_http(
            port,
            &format!("GET /guide HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        )
        .await;
        assert!(get_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(get_resp.contains("X-Frame-Options: DENY"));
        assert!(get_resp.contains("Content-Security-Policy:"));
        assert!(get_resp.contains(&token));

        // 2. 错误 Host -> 403
        let bad_host = send_raw_http(
            port,
            &format!(
                "POST /import HTTP/1.1\r\nHost: evil.example\r\nOrigin: http://127.0.0.1:{port}\r\nX-Homura-Token: {token}\r\nContent-Length: 2\r\n\r\n{{}}"
            ),
        )
        .await;
        assert!(bad_host.starts_with("HTTP/1.1 403 Forbidden"));

        // 3. 错误 Origin -> 403
        let bad_origin = send_raw_http(
            port,
            &format!(
                "POST /import HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.example\r\nX-Homura-Token: {token}\r\nContent-Length: 2\r\n\r\n{{}}"
            ),
        )
        .await;
        assert!(bad_origin.starts_with("HTTP/1.1 403 Forbidden"));

        // 4. 缺失或错误令牌 -> 403
        let bad_token = send_raw_http(
            port,
            &format!(
                "POST /import HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-Homura-Token: wrong\r\nContent-Length: 2\r\n\r\n{{}}"
            ),
        )
        .await;
        assert!(bad_token.starts_with("HTTP/1.1 403 Forbidden"));

        // 5. 超大请求体 (> 32 KiB) -> 413
        let too_large = send_raw_http(
            port,
            &format!(
                "POST /import HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-Homura-Token: {token}\r\nContent-Length: {}\r\n\r\n",
                MAX_GUIDE_BODY_BYTES + 1
            ),
        )
        .await;
        assert!(too_large.starts_with("HTTP/1.1 413 Payload Too Large"));

        // 6. Web 客户端 JSON -> 400 + GDRIVE_WEB_CLIENT_UNSUPPORTED
        let web_body = r#"{"web":{"client_id":"123.apps.googleusercontent.com","client_secret":"sec"}}"#;
        let web_resp = send_raw_http(
            port,
            &format!(
                "POST /import HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-Homura-Token: {token}\r\nContent-Length: {}\r\n\r\n{web_body}",
                web_body.len()
            ),
        )
        .await;
        assert!(web_resp.starts_with("HTTP/1.1 400 Bad Request"));
        assert!(web_resp.contains("GDRIVE_WEB_CLIENT_UNSUPPORTED"));

        // 7. 合法桌面应用 OAuth JSON -> 200 且响应不泄露 secret
        let ok_body = r#"{"installed":{"client_id":"1234567890-abcdef.apps.googleusercontent.com","client_secret":"TOP_SECRET_DO_NOT_ECHO"}}"#;
        let ok_resp = send_raw_http(
            port,
            &format!(
                "POST /import HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-Homura-Token: {token}\r\nContent-Length: {}\r\n\r\n{ok_body}",
                ok_body.len()
            ),
        )
        .await;
        assert!(ok_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(ok_resp.contains(r#""ok":true"#));
        assert!(ok_resp.contains(r#""authMode":"oauth""#));
        assert!(!ok_resp.contains("TOP_SECRET_DO_NOT_ECHO"));

        // 8. POST /start-oauth -> 200 + authUrl
        let oauth_resp = send_raw_http(
            port,
            &format!(
                "POST /start-oauth HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-Homura-Token: {token}\r\nContent-Length: 0\r\n\r\n"
            ),
        )
        .await;
        assert!(oauth_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(oauth_resp.contains("https://accounts.google.com/o/oauth2/v2/auth?test=1"));

        let _ = done_tx.send(());
        let _ = server.await;
        });
    }
}
