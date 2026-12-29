/* ============================================================================
HOMURA · WebDAV 远程阅读
----------------------------------------------------------------------------
只允许配置根目录内的 PROPFIND 与有界 Range GET；不写入书本文件，不跟随
重定向，不把密码或服务器错误正文返回给日志。
========================================================================== */
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{header, Method, Url};
use serde::Serialize;
use std::{error::Error, io};
use tauri::AppHandle;

const MAX_BYTES: usize = 8 * 1024 * 1024;
const PROPFIND: &str = r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getetag/><d:getlastmodified/></d:prop></d:propfind>"#;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadResponse {
    status: u16,
    body: String,
    content_range: Option<String>,
    etag: Option<String>,
    last_modified: Option<String>,
    retry_after: Option<String>,
}

fn decode_safe_segments(path: &str) -> Result<Vec<Vec<u8>>, String> {
    let trimmed = path
        .strip_prefix('/')
        .ok_or("NATIVE_SECURITY_LIMIT: WebDAV 路径无效")?;
    let trimmed = trimmed.strip_suffix('/').unwrap_or(trimmed);
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut segments = Vec::new();
    // 禁止编码后的分隔符和双重编码，避免代理与源站解码层数不一致。
    for part in trimmed.split('/') {
        if part.is_empty() {
            return Err("NATIVE_SECURITY_LIMIT: WebDAV 路径无效".into());
        }
        let bytes = part.as_bytes();
        let mut decoded = Vec::with_capacity(bytes.len());
        let mut index = 0;
        while index < bytes.len() {
            let byte = if bytes[index] == b'%' {
                let hex = part
                    .get(index + 1..index + 3)
                    .filter(|slice| slice.bytes().all(|b| b.is_ascii_hexdigit()))
                    .ok_or("WebDAV 路径编码无效")?;
                index += 2;
                u8::from_str_radix(hex, 16).map_err(|_| "WebDAV 路径编码无效")?
            } else {
                bytes[index]
            };
            if byte < 32 || matches!(byte, 127 | b'/' | b'\\' | b'%') {
                return Err("NATIVE_SECURITY_LIMIT: WebDAV 路径无效".into());
            }
            decoded.push(byte);
            index += 1;
        }
        if decoded == b"." || decoded == b".." {
            return Err("NATIVE_SECURITY_LIMIT: WebDAV 路径无效".into());
        }
        segments.push(decoded);
    }
    Ok(segments)
}

fn scoped_url(root: &str, raw: &str) -> Result<(Url, Url), String> {
    let root = crate::sync_webdav::parse_webdav_url(root)?;
    let url = crate::sync_webdav::parse_webdav_url(raw)?;
    if !root.path().ends_with('/') || url.origin() != root.origin() {
        return Err("NATIVE_SECURITY_LIMIT: WebDAV 路径超出配置目录".into());
    }
    let root_segments = decode_safe_segments(root.path())?;
    let url_segments = decode_safe_segments(url.path())?;
    if url_segments.len() < root_segments.len()
        || url_segments[..root_segments.len()] != root_segments[..]
    {
        return Err("NATIVE_SECURITY_LIMIT: WebDAV 路径超出配置目录".into());
    }
    Ok((root, url))
}

fn range_size(value: &str) -> Option<usize> {
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    let start: u64 = start.parse().ok()?;
    let end: u64 = end.parse().ok()?;
    let size = end.checked_sub(start)?.checked_add(1)?;
    (size <= MAX_BYTES as u64).then_some(size as usize)
}

fn valid_etag_header(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 1024 {
        return false;
    }
    let core = trimmed.strip_prefix("W/").unwrap_or(trimmed);
    let quoted = core.len() >= 2
        && core.starts_with('"')
        && core.ends_with('"')
        && core.as_bytes()[1..core.len() - 1]
            .iter()
            .all(|byte| *byte == 0x21 || (0x23..=0x7e).contains(byte) || *byte >= 0x80);
    let unquoted = trimmed != "*"
        && !trimmed.starts_with("W/")
        && !trimmed.starts_with("w/")
        && trimmed.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'.' | b'_' | b':' | b'=' | b'+' | b'/' | b'-')
        });
    quoted || unquoted
}

fn valid_http_date_header(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.bytes().all(|byte| (0x20..=0x7e).contains(&byte))
}

fn request_error(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        return "WEBDAV_TIMEOUT";
    }
    let mut source = error.source();
    while let Some(cause) = source {
        let io_error = cause.downcast_ref::<io::Error>();
        if let Some(tls_error) = cause.downcast_ref::<rustls::Error>() {
            return match tls_error {
                rustls::Error::InvalidCertificate(_) | rustls::Error::NoCertificatesPresented => {
                    "WEBDAV_CERTIFICATE"
                }
                _ => "WEBDAV_TLS",
            };
        }
        if io_error.is_some_and(|inner| inner.kind() == io::ErrorKind::ConnectionRefused) {
            return "WEBDAV_CONNECTION_REFUSED";
        }
        // hyper-util 的 DNS 错误类型未导出，只匹配固定类别，不透传错误详情。
        if error.is_connect() && cause.to_string() == "dns error" {
            return "WEBDAV_DNS";
        }
        // reqwest 的 TLS 错误可能有多层 io::Error，source() 会跳过其内部错误。
        source = io_error
            .and_then(io::Error::get_ref)
            .map(|inner| inner as &dyn Error)
            .or_else(|| cause.source());
    }
    if error.is_connect() {
        "WEBDAV_CONNECT"
    } else {
        "WEBDAV_REQUEST_FAILED"
    }
}

async fn read_with_proxy(
    root: String,
    url: String,
    username: String,
    password: String,
    method: String,
    range: Option<String>,
    validator: Option<String>,
    modified: Option<String>,
    proxy: Option<&crate::android_proxy::ResolvedProxy>,
    app: Option<&AppHandle>,
) -> Result<ReadResponse, String> {
    let (root, url) = scoped_url(&root, &url)?;
    if username.len() > 2048
        || password.len() > 32768
        || username.contains([':', '\r', '\n', '\0'])
        || password.contains(['\r', '\n', '\0'])
        || validator.as_deref().is_some_and(|v| !valid_etag_header(v))
        || modified
            .as_deref()
            .is_some_and(|m| !valid_http_date_header(m))
    {
        return Err("WebDAV 请求参数格式无效".into());
    }
    let limit = match method.as_str() {
        "PROPFIND" if range.is_none() && url.path().ends_with('/') => MAX_BYTES,
        "GET" => range
            .as_deref()
            .and_then(range_size)
            .ok_or("WebDAV Range 无效")?,
        _ => return Err("WebDAV 读取方法无效".into()),
    };
    let client = crate::sync_webdav::connection_client(app, &root, &username, proxy).await?;
    let mut request = client
        .request(
            Method::from_bytes(method.as_bytes()).map_err(|_| "WebDAV 方法无效")?,
            url,
        )
        .header(header::ACCEPT_ENCODING, "identity");
    if !username.is_empty() || !password.is_empty() {
        request = request.basic_auth(username, Some(password));
    }
    if method == "PROPFIND" {
        request = request
            .header("Depth", "1")
            .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
            .body(PROPFIND);
    }
    if let Some(range) = range {
        request = request.header(header::RANGE, range);
    }
    if let Some(validator) = validator {
        request = request.header(header::IF_MATCH, validator);
    } else if let Some(modified) = modified {
        request = request.header(header::IF_UNMODIFIED_SINCE, modified);
    }
    let mut response = request.send().await.map_err(request_error)?;
    let status = response.status().as_u16();
    let field = |name| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    };
    let content_range = field(header::CONTENT_RANGE);
    let etag = field(header::ETAG);
    let last_modified = field(header::LAST_MODIFIED);
    let retry_after = field(header::RETRY_AFTER);
    // 非预期状态只返回状态码，尤其不能接收服务器忽略 Range 后返回的整本书。
    let mut bytes = Vec::new();
    if method == "PROPFIND" && status == 207 || method == "GET" && status == 206 {
        if response
            .content_length()
            .is_some_and(|size| size > limit as u64)
        {
            return Err("NATIVE_LIMIT_EXCEEDED: 远端响应超限".into());
        }
        while let Some(chunk) = response.chunk().await.map_err(|error| {
            if error.is_timeout() {
                "WEBDAV_TIMEOUT"
            } else {
                "WEBDAV_RESPONSE_READ"
            }
        })? {
            if bytes.len() + chunk.len() > limit {
                return Err("NATIVE_LIMIT_EXCEEDED: 远端响应超限".into());
            }
            bytes.extend_from_slice(&chunk);
        }
    }
    Ok(ReadResponse {
        status,
        body: STANDARD.encode(bytes),
        content_range,
        etag,
        last_modified,
        retry_after,
    })
}

#[tauri::command]
pub async fn webdav_read(
    app: AppHandle,
    root: String,
    url: String,
    username: String,
    password: String,
    method: String,
    range: Option<String>,
    validator: Option<String>,
    modified: Option<String>,
) -> Result<ReadResponse, String> {
    let proxy = crate::android_proxy::resolve_android_system_proxy(&app).await;
    read_with_proxy(
        root,
        url,
        username,
        password,
        method,
        range,
        validator,
        modified,
        proxy.as_ref(),
        Some(&app),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_connection_timeout_and_refusal() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        use std::{net::TcpListener, time::Duration};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/books/", listener.local_addr().unwrap());
        tauri::async_runtime::block_on(async {
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_millis(200))
                .build()
                .unwrap();
            let fetch_directory = || {
                client
                    .request(Method::from_bytes(b"PROPFIND").unwrap(), &url)
                    .send()
            };
            let timeout = fetch_directory().await.unwrap_err();
            assert_eq!(request_error(timeout), "WEBDAV_TIMEOUT");

            drop(listener);
            let refused = fetch_directory().await.unwrap_err();
            assert_eq!(request_error(refused), "WEBDAV_CONNECTION_REFUSED");
        });
    }

    #[test]
    fn scope_and_range_are_bounded() {
        let root = "https://dav.example/books/";
        assert!(scoped_url(root, "https://dav.example/books/%E4%B9%A6.epub").is_ok());
        // 兼容坚果云等返回小写百分号或不同转义形式（如 [ 与 %5b）的目录与文件路径。
        let chinese_root = "https://dav.jianguoyun.com/dav/%E6%88%91%E7%9A%84%E5%9D%9A%E6%9E%9C%E4%BA%91/";
        assert!(scoped_url(
            chinese_root,
            "https://dav.jianguoyun.com/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%91/%5bKmoe%5d%e5%8d%b701.epub"
        ).is_ok());
        assert!(scoped_url(
            "https://dav.jianguoyun.com/dav/%E6%88%91%E7%9A%84%E5%9D%9A%E6%9E%9C%E4%BA%91/[%E6%BC%AB%E7%94%BB]/",
            "https://dav.jianguoyun.com/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%91/%5b%e6%bc%ab%e7%94%bb%5d/01.epub"
        ).is_ok());
        assert!(scoped_url(
            chinese_root,
            "https://dav.jianguoyun.com/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%912/a.epub"
        ).is_err());
        assert!(valid_etag_header("\"v1\""));
        assert!(valid_etag_header("75iwpZc4vlE99aDunXxBsQ"));
        assert!(!valid_etag_header("*"));
        assert!(!valid_etag_header("W/bare"));
        for url in [
            "https://evil.example/books/a",
            "https://dav.example/books2/a",
            "https://dav.example/books/%2fetc",
            "https://dav.example/books/%252e%252e/a",
            "https://dav.example/books/%5cetc",
            "https://u:p@dav.example/books/a",
            "https://dav.example/books/a?q=1",
        ] {
            assert!(scoped_url(root, url).is_err(), "{url}");
        }
        assert_eq!(range_size("bytes=0-0"), Some(1));
        for value in [
            "bytes=0-",
            "bytes=1-0",
            "bytes=0-8388608",
            "bytes=0-1,3-4",
            "bytes=-1",
        ] {
            assert!(range_size(value).is_none());
        }
    }
    #[test]
    fn read_requests_are_scoped_and_never_accept_whole_books() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        for (method, raw, expected) in [
            ("PROPFIND", "HTTP/1.1 207 Multi-Status\r\nContent-Length: 4\r\n\r\n<d/>", 207),
            ("GET", "HTTP/1.1 206 Partial Content\r\nContent-Length: 1\r\nContent-Range: bytes 0-0/100\r\nETag: \"v1\"\r\n\r\nx", 206),
            ("GET", "HTTP/1.1 200 OK\r\nContent-Length: 999999999\r\n\r\n", 200),
            ("GET", "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/secret\r\nContent-Length: 0\r\n\r\n", 302),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let root = format!("http://{}/books/", listener.local_addr().unwrap());
            let worker = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() { break; }
                    headers.push_str(&line);
                }
                let headers = headers.to_ascii_lowercase();
                assert!(headers.starts_with(&method.to_ascii_lowercase()));
                let auth = format!("authorization: basic {}", STANDARD.encode("user:pass")).to_ascii_lowercase();
                assert!(headers.contains(&auth));
                if method == "PROPFIND" { assert!(headers.contains("depth: 1")); }
                else { assert!(headers.contains("range: bytes=0-0")); assert!(headers.contains("if-match: \"v1\"")); }
                stream.write_all(raw.as_bytes()).unwrap();
            });
            let range = (method == "GET").then(|| "bytes=0-0".into());
            let result = tauri::async_runtime::block_on(read_with_proxy(root.clone(), root, "user".into(), "pass".into(), method.into(), range, Some("\"v1\"".into()), None, None, None)).unwrap();
            assert_eq!(result.status, expected);
            if expected == 200 || expected == 302 { assert!(result.body.is_empty()); }
            if expected == 206 { assert_eq!(STANDARD.decode(result.body).unwrap(), b"x"); assert_eq!(result.content_range.as_deref(), Some("bytes 0-0/100")); }
            worker.join().unwrap();
        }
    }

    #[test]
    fn propfind_https_routes_through_resolved_proxy() {
        if std::env::var_os("HOMURA_SKIP_LOOPBACK").is_some() {
            return;
        }
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        let proxy_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        proxy_listener.set_nonblocking(true).unwrap();
        let stop_proxy = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_proxy_worker = stop_proxy.clone();
        let proxy_worker = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            loop {
                match proxy_listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).unwrap();
                        let mut reader = BufReader::new(stream.try_clone().unwrap());
                        let mut request_line = String::new();
                        reader.read_line(&mut request_line).unwrap();
                        loop {
                            let mut line = String::new();
                            reader.read_line(&mut line).unwrap();
                            if line == "\r\n" || line.is_empty() {
                                break;
                            }
                        }
                        stream
                            .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .unwrap();
                        return Some(request_line);
                    }
                    Err(error)
                        if error.kind() == std::io::ErrorKind::WouldBlock
                            && !stop_proxy_worker.load(std::sync::atomic::Ordering::Relaxed)
                            && std::time::Instant::now() < deadline =>
                    {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Err(_) => return None,
                }
            }
        });

        let proxy = crate::android_proxy::format_proxy("127.0.0.1", proxy_port, &[]).unwrap();
        let root = "https://dav.example/books/".to_string();
        let result = tauri::async_runtime::block_on(read_with_proxy(
            root.clone(),
            root,
            "user".into(),
            "pass".into(),
            "PROPFIND".into(),
            None,
            None,
            None,
            Some(&proxy),
            None,
        ));
        assert!(result.is_err());
        stop_proxy.store(true, std::sync::atomic::Ordering::Relaxed);
        let connect_line = proxy_worker
            .join()
            .unwrap()
            .expect("proxy did not receive CONNECT");
        assert!(connect_line.starts_with("CONNECT dav.example:443 HTTP/1.1"));
    }
}
