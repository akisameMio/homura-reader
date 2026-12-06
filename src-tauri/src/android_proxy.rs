/* ============================================================================
HOMURA · Android 系统代理解析
----------------------------------------------------------------------------
reqwest 在 Android 上不会读取 ConnectivityManager 代理（含 Clash 等 VPN
设置的 HTTP 代理与 Wi-Fi 代理）。这里统一规范化主机、端口与排除列表，供同步、
远程书库与更新下载共用。
========================================================================== */

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedProxy {
    pub(crate) url: String,
    pub(crate) no_proxy: Option<String>,
}

impl ResolvedProxy {
    pub(crate) fn to_reqwest_proxy(&self) -> Result<reqwest::Proxy, reqwest::Error> {
        let proxy = reqwest::Proxy::all(&self.url)?;
        Ok(proxy.no_proxy(
            self.no_proxy
                .as_deref()
                .and_then(reqwest::NoProxy::from_string),
        ))
    }
}

#[cfg(any(target_os = "android", test))]
fn convert_ipv4_wildcard(entry: &str) -> Option<String> {
    let parts: Vec<&str> = entry.split('.').collect();
    if parts.last().copied() != Some("*") {
        return None;
    }
    let octets = &parts[..parts.len() - 1];
    if octets.is_empty()
        || octets.len() > 3
        || octets.iter().any(|part| part.parse::<u8>().is_err())
    {
        return None;
    }
    match octets.len() {
        1 => Some(format!("{}.0.0.0/8", octets[0])),
        2 => Some(format!("{}.{}.0.0/16", octets[0], octets[1])),
        3 => Some(format!("{}.{}.{}.0/24", octets[0], octets[1], octets[2])),
        _ => None,
    }
}

#[cfg(any(target_os = "android", test))]
fn normalize_exclusion_entry(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 255
        || trimmed
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
    {
        return None;
    }
    if trimmed == "*" {
        return Some("*".to_string());
    }

    let candidate = if trimmed.starts_with('[') && trimmed.ends_with(']') && trimmed.len() > 2 {
        trimmed[1..trimmed.len() - 1].to_string()
    } else if let Some(rest) = trimmed.strip_prefix("*.") {
        if rest.is_empty() {
            return None;
        }
        format!(".{rest}")
    } else if let Some(cidr) = convert_ipv4_wildcard(trimmed) {
        cidr
    } else {
        trimmed.to_string()
    };

    if candidate.contains('*') {
        return None;
    }
    if let Some((_, prefix)) = candidate.split_once('/') {
        if prefix.parse::<u8>().is_err() {
            return None;
        }
    }
    Some(candidate)
}

#[cfg(any(target_os = "android", test))]
fn build_no_proxy(exclusions: &[String]) -> Option<String> {
    let mut normalized = Vec::new();
    let mut push_unique = |value: String| {
        if !normalized.iter().any(|existing| existing == &value) {
            normalized.push(value);
        }
    };

    for item in exclusions {
        for part in item.split(',') {
            if let Some(entry) = normalize_exclusion_entry(part) {
                push_unique(entry);
            }
        }
    }
    for loopback in ["localhost", "127.0.0.1", "::1"] {
        push_unique(loopback.to_string());
    }

    (!normalized.is_empty()).then(|| normalized.join(","))
}

#[cfg(any(target_os = "android", test))]
pub(crate) fn format_proxy(
    raw_host: &str,
    port: u16,
    exclusions: &[String],
) -> Option<ResolvedProxy> {
    if raw_host.chars().any(|character| character.is_control()) {
        return None;
    }
    let host = raw_host.trim();
    let valid = !host.is_empty()
        && host.len() <= 255
        && port > 0
        && !host.chars().any(|character| {
            character.is_whitespace() || matches!(character, '/' | '\\' | '@' | '#' | '?' | '%')
        });
    if !valid {
        return None;
    }

    let formatted_host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };

    let url = format!("http://{formatted_host}:{port}");
    reqwest::Url::parse(&url).ok()?;
    Some(ResolvedProxy {
        url,
        no_proxy: build_no_proxy(exclusions),
    })
}

pub(crate) async fn resolve_android_system_proxy(app: &tauri::AppHandle) -> Option<ResolvedProxy> {
    #[cfg(target_os = "android")]
    {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            use tauri::Manager;
            let installer =
                app.try_state::<tauri_plugin_android_installer::AndroidInstaller<tauri::Wry>>()?;
            match installer.system_proxy() {
                Ok(Some(proxy)) => format_proxy(&proxy.host, proxy.port, &proxy.exclusions),
                Ok(None) => None,
                Err(error) => {
                    eprintln!("读取 Android 系统代理失败: {error}");
                    None
                }
            }
        })
        .await
        .ok()
        .flatten()
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_host_and_port_and_brackets_ipv6() {
        assert!(format_proxy("", 7890, &[]).is_none());
        assert!(format_proxy("   ", 7890, &[]).is_none());
        assert!(format_proxy("127.0.0.1", 0, &[]).is_none());
        assert!(format_proxy(&"a".repeat(256), 7890, &[]).is_none());
        assert!(format_proxy("127.0.0.1/path", 7890, &[]).is_none());
        assert!(format_proxy("127.0.0.1\\path", 7890, &[]).is_none());
        assert!(format_proxy("[not-ipv6]", 7890, &[]).is_none());
        assert!(format_proxy("user@127.0.0.1", 7890, &[]).is_none());
        assert!(format_proxy("127.0.0.1?a=1", 7890, &[]).is_none());
        assert!(format_proxy("127.0.0.1#frag", 7890, &[]).is_none());
        assert!(format_proxy("127.0.0.1\n", 7890, &[]).is_none());
        assert!(format_proxy("127.0.0.1 2", 7890, &[]).is_none());

        let v4 = format_proxy(" 127.0.0.1 ", 7890, &[]).unwrap();
        assert_eq!(v4.url, "http://127.0.0.1:7890");
        assert_eq!(v4.no_proxy.as_deref(), Some("localhost,127.0.0.1,::1"));

        let v6 = format_proxy("::1", 7890, &[]).unwrap();
        assert_eq!(v6.url, "http://[::1]:7890");

        let v6_bracketed = format_proxy("[fd00::1]", 7890, &[]).unwrap();
        assert_eq!(v6_bracketed.url, "http://[fd00::1]:7890");
    }

    #[test]
    fn normalizes_exclusions_and_preserves_loopback_defaults() {
        let exclusions = vec![
            "*.local, [::1]".to_string(),
            "10.*".to_string(),
            "172.16.*".to_string(),
            "192.168.1.*".to_string(),
            "192.168.0.0/16".to_string(),
            "foo*bar".to_string(),
            "foo/bar".to_string(),
            "bad host".to_string(),
            "bad\thost".to_string(),
            "a".repeat(256),
            "".to_string(),
            "example.com".to_string(),
            "example.com".to_string(),
        ];
        let resolved = format_proxy("127.0.0.1", 7890, &exclusions).unwrap();
        assert_eq!(
            resolved.no_proxy.as_deref(),
            Some(".local,::1,10.0.0.0/8,172.16.0.0/16,192.168.1.0/24,192.168.0.0/16,example.com,localhost,127.0.0.1")
        );
        assert!(resolved.to_reqwest_proxy().is_ok());

        let wildcard = format_proxy("127.0.0.1", 7890, &["*".to_string()]).unwrap();
        assert_eq!(
            wildcard.no_proxy.as_deref(),
            Some("*,localhost,127.0.0.1,::1")
        );
    }
}
