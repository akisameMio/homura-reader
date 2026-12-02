use serde::Serialize;
use std::collections::HashMap;

const MAX_FONT_NAME_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontInfo {
    pub name: String,
    pub supports_cjk: bool,
    pub supports_latin: bool,
}

fn is_valid_font_name(name: &str) -> bool {
    if name.is_empty() || name.chars().count() > MAX_FONT_NAME_CHARS {
        return false;
    }
    if name.starts_with('.') || name.starts_with('@') {
        return false;
    }
    !name.chars().any(|ch| {
        ch.is_control()
            || matches!(
                ch,
                '"' | '\'' | ';' | '{' | '}' | '\\' | '(' | ')' | ':' | '/'
            )
    })
}

fn normalize_font_infos(raw: impl IntoIterator<Item = SystemFontInfo>) -> Vec<SystemFontInfo> {
    let mut map: HashMap<String, SystemFontInfo> = HashMap::new();
    for item in raw {
        let trimmed = item.name.trim();
        if !is_valid_font_name(trimmed) {
            continue;
        }
        let key = trimmed.to_lowercase();
        map.entry(key)
            .and_modify(|existing| {
                existing.supports_cjk |= item.supports_cjk;
                existing.supports_latin |= item.supports_latin;
            })
            .or_insert_with(|| SystemFontInfo {
                name: trimmed.to_string(),
                supports_cjk: item.supports_cjk,
                supports_latin: item.supports_latin,
            });
    }
    let mut families: Vec<SystemFontInfo> = map.into_values().collect();
    families.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
    });
    families
}

#[cfg(target_os = "macos")]
fn query_system_font_infos() -> Vec<SystemFontInfo> {
    use std::ffi::{c_char, c_void, CStr};

    type CFArrayRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFTypeRef = *const c_void;
    type CTFontRef = *const c_void;
    type CFIndex = isize;
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const CJK_PROBE: [u16; 3] = [0x4E2D, 0x7684, 0x6C38]; // 中 的 永
    const LATIN_PROBE: [u16; 3] = [0x0041, 0x0061, 0x0030]; // A a 0

    #[link(name = "CoreText", kind = "framework")]
    extern "C" {
        fn CTFontManagerCopyAvailableFontFamilyNames() -> CFArrayRef;
        fn CTFontCreateWithName(name: CFStringRef, size: f64, matrix: *const c_void) -> CTFontRef;
        fn CTFontGetGlyphsForCharacters(
            font: CTFontRef,
            characters: *const u16,
            glyphs: *mut u16,
            count: CFIndex,
        ) -> u8;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(array: CFArrayRef) -> CFIndex;
        fn CFArrayGetValueAtIndex(array: CFArrayRef, idx: CFIndex) -> *const c_void;
        fn CFStringGetCStringPtr(string: CFStringRef, encoding: u32) -> *const c_char;
        fn CFStringGetLength(string: CFStringRef) -> CFIndex;
        fn CFStringGetMaximumSizeForEncoding(length: CFIndex, encoding: u32) -> CFIndex;
        fn CFStringGetCString(
            string: CFStringRef,
            buffer: *mut c_char,
            buffer_size: CFIndex,
            encoding: u32,
        ) -> u8;
        fn CFRelease(cf: CFTypeRef);
    }

    unsafe fn decode_cfstring(item: CFStringRef) -> Option<String> {
        let ptr = CFStringGetCStringPtr(item, K_CF_STRING_ENCODING_UTF8);
        if !ptr.is_null() {
            return CStr::from_ptr(ptr).to_str().ok().map(|s| s.to_string());
        }
        let len = CFStringGetLength(item);
        let max_size = CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8) + 1;
        if max_size <= 1 || max_size > 4096 {
            return None;
        }
        let mut buffer = vec![0u8; max_size as usize];
        let ok = CFStringGetCString(
            item,
            buffer.as_mut_ptr() as *mut c_char,
            max_size,
            K_CF_STRING_ENCODING_UTF8,
        );
        if ok == 0 {
            return None;
        }
        CStr::from_ptr(buffer.as_ptr() as *const c_char)
            .to_str()
            .ok()
            .map(|s| s.to_string())
    }

    unsafe {
        let array = CTFontManagerCopyAvailableFontFamilyNames();
        if array.is_null() {
            return Vec::new();
        }
        let count = CFArrayGetCount(array);
        let mut infos = Vec::with_capacity(count.max(0) as usize);
        for index in 0..count {
            let item = CFArrayGetValueAtIndex(array, index) as CFStringRef;
            if item.is_null() {
                continue;
            }
            let Some(name) = decode_cfstring(item) else {
                continue;
            };
            let trimmed = name.trim();
            if !is_valid_font_name(trimmed) {
                continue;
            }
            let mut supports_cjk = false;
            let mut supports_latin = true;
            let font = CTFontCreateWithName(item, 12.0, std::ptr::null());
            if !font.is_null() {
                let mut cjk_glyphs = [0u16; 3];
                let cjk_ok = CTFontGetGlyphsForCharacters(
                    font,
                    CJK_PROBE.as_ptr(),
                    cjk_glyphs.as_mut_ptr(),
                    CJK_PROBE.len() as CFIndex,
                );
                supports_cjk = cjk_ok != 0 || cjk_glyphs.iter().any(|&g| g != 0);

                let mut latin_glyphs = [0u16; 3];
                let latin_ok = CTFontGetGlyphsForCharacters(
                    font,
                    LATIN_PROBE.as_ptr(),
                    latin_glyphs.as_mut_ptr(),
                    LATIN_PROBE.len() as CFIndex,
                );
                supports_latin = latin_ok != 0 && latin_glyphs.iter().all(|&g| g != 0);

                CFRelease(font);
            }
            infos.push(SystemFontInfo {
                name: trimmed.to_string(),
                supports_cjk,
                supports_latin,
            });
        }
        CFRelease(array);
        infos
    }
}

#[cfg(target_os = "windows")]
fn query_system_font_infos() -> Vec<SystemFontInfo> {
    use std::ffi::c_void;

    const DEFAULT_CHARSET: u8 = 1;
    const LF_FACESIZE: usize = 32;
    const GGI_MARK_NONEXISTING_GLYPHS: u32 = 1;
    const CJK_PROBE: [u16; 3] = [0x4E2D, 0x7684, 0x6C38];
    const LATIN_PROBE: [u16; 3] = [0x0041, 0x0061, 0x0030];

    #[repr(C)]
    struct LogFontW {
        lf_height: i32,
        lf_width: i32,
        lf_escapement: i32,
        lf_orientation: i32,
        lf_weight: i32,
        lf_italic: u8,
        lf_underline: u8,
        lf_strike_out: u8,
        lf_char_set: u8,
        lf_out_precision: u8,
        lf_clip_precision: u8,
        lf_quality: u8,
        lf_pitch_and_family: u8,
        lf_face_name: [u16; LF_FACESIZE],
    }

    type EnumFontFamExProcW =
        unsafe extern "system" fn(*const LogFontW, *const c_void, u32, isize) -> i32;

    #[link(name = "user32")]
    extern "system" {
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn EnumFontFamiliesExW(
            hdc: *mut c_void,
            lp_logfont: *const LogFontW,
            lp_proc: EnumFontFamExProcW,
            lparam: isize,
            dw_flags: u32,
        ) -> i32;
        fn CreateFontIndirectW(lplf: *const LogFontW) -> *mut c_void;
        fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
        fn DeleteObject(ho: *mut c_void) -> i32;
        fn GetGlyphIndicesW(
            hdc: *mut c_void,
            lpstr: *const u16,
            c: i32,
            pgi: *mut u16,
            fl: u32,
        ) -> u32;
    }

    unsafe extern "system" fn collect_font(
        logfont: *const LogFontW,
        _metrics: *const c_void,
        _font_type: u32,
        lparam: isize,
    ) -> i32 {
        if !logfont.is_null() && lparam != 0 {
            let names = &mut *(lparam as *mut Vec<String>);
            let face = &(*logfont).lf_face_name;
            let len = face.iter().position(|&c| c == 0).unwrap_or(face.len());
            let name = String::from_utf16_lossy(&face[..len]);
            names.push(name);
        }
        1
    }

    unsafe {
        let hdc = GetDC(std::ptr::null_mut());
        if hdc.is_null() {
            return Vec::new();
        }
        let mut logfont: LogFontW = std::mem::zeroed();
        logfont.lf_char_set = DEFAULT_CHARSET;
        let mut raw_names = Vec::<String>::new();
        EnumFontFamiliesExW(
            hdc,
            &logfont,
            collect_font,
            (&mut raw_names as *mut Vec<String>) as isize,
            0,
        );

        let mut seen = std::collections::HashSet::new();
        let mut infos = Vec::new();
        for raw in raw_names {
            let trimmed = raw.trim();
            if !is_valid_font_name(trimmed) || !seen.insert(trimmed.to_lowercase()) {
                continue;
            }
            let mut probe_lf: LogFontW = std::mem::zeroed();
            probe_lf.lf_char_set = DEFAULT_CHARSET;
            let utf16: Vec<u16> = trimmed.encode_utf16().take(LF_FACESIZE - 1).collect();
            for (i, ch) in utf16.into_iter().enumerate() {
                probe_lf.lf_face_name[i] = ch;
            }
            let mut supports_cjk = false;
            let mut supports_latin = true;
            let hfont = CreateFontIndirectW(&probe_lf);
            if !hfont.is_null() {
                let prev = SelectObject(hdc, hfont);
                let mut cjk_glyphs = [0xFFFFu16; 3];
                if GetGlyphIndicesW(
                    hdc,
                    CJK_PROBE.as_ptr(),
                    CJK_PROBE.len() as i32,
                    cjk_glyphs.as_mut_ptr(),
                    GGI_MARK_NONEXISTING_GLYPHS,
                ) != u32::MAX
                {
                    supports_cjk = cjk_glyphs.iter().any(|&g| g != 0xFFFF);
                }
                let mut latin_glyphs = [0xFFFFu16; 3];
                if GetGlyphIndicesW(
                    hdc,
                    LATIN_PROBE.as_ptr(),
                    LATIN_PROBE.len() as i32,
                    latin_glyphs.as_mut_ptr(),
                    GGI_MARK_NONEXISTING_GLYPHS,
                ) != u32::MAX
                {
                    supports_latin = latin_glyphs.iter().all(|&g| g != 0xFFFF);
                }
                SelectObject(hdc, prev);
                DeleteObject(hfont);
            }
            infos.push(SystemFontInfo {
                name: trimmed.to_string(),
                supports_cjk,
                supports_latin,
            });
        }
        ReleaseDC(std::ptr::null_mut(), hdc);
        infos
    }
}

#[cfg(target_os = "linux")]
fn query_system_font_infos() -> Vec<SystemFontInfo> {
    use std::collections::HashSet;

    fn run_fc_list(pattern: &str) -> Vec<String> {
        let Ok(output) = std::process::Command::new("fc-list")
            .args([pattern, "family"])
            .output()
        else {
            return Vec::new();
        };
        if !output.status.success() {
            return Vec::new();
        }
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .flat_map(|line| line.split(','))
            .map(|part| part.trim().to_string())
            .collect()
    }

    let cjk_set: HashSet<String> = run_fc_list(":lang=zh")
        .into_iter()
        .map(|name| name.to_lowercase())
        .collect();
    let latin_set: HashSet<String> = run_fc_list(":lang=en")
        .into_iter()
        .map(|name| name.to_lowercase())
        .collect();

    run_fc_list(":")
        .into_iter()
        .map(|name| {
            let key = name.to_lowercase();
            SystemFontInfo {
                supports_cjk: cjk_set.contains(&key),
                supports_latin: latin_set.is_empty() || latin_set.contains(&key),
                name,
            }
        })
        .collect()
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn query_system_font_infos() -> Vec<SystemFontInfo> {
    Vec::new()
}

#[tauri::command]
pub fn list_system_fonts_info() -> Vec<SystemFontInfo> {
    normalize_font_infos(query_system_font_infos())
}

#[tauri::command]
pub fn list_system_fonts() -> Vec<String> {
    list_system_fonts_info()
        .into_iter()
        .map(|item| item.name)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_hidden_invalid_and_merges_capabilities_sorted() {
        let input = vec![
            SystemFontInfo {
                name: ".SF NS".to_string(),
                supports_cjk: true,
                supports_latin: true,
            },
            SystemFontInfo {
                name: "@SimSun".to_string(),
                supports_cjk: true,
                supports_latin: true,
            },
            SystemFontInfo {
                name: "  Songti SC ".to_string(),
                supports_cjk: true,
                supports_latin: false,
            },
            SystemFontInfo {
                name: "songti sc".to_string(),
                supports_cjk: false,
                supports_latin: true,
            },
            SystemFontInfo {
                name: "Academy Engraved LET".to_string(),
                supports_cjk: false,
                supports_latin: true,
            },
            SystemFontInfo {
                name: "Bad;Font".to_string(),
                supports_cjk: false,
                supports_latin: true,
            },
        ];
        assert_eq!(
            normalize_font_infos(input),
            vec![
                SystemFontInfo {
                    name: "Academy Engraved LET".to_string(),
                    supports_cjk: false,
                    supports_latin: true,
                },
                SystemFontInfo {
                    name: "Songti SC".to_string(),
                    supports_cjk: true,
                    supports_latin: true,
                },
            ]
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_classifies_cjk_and_latin_fonts() {
        let infos = list_system_fonts_info();
        assert!(!infos.is_empty(), "macOS 应返回非空系统字体列表");
        assert!(infos.iter().any(|item| item.supports_cjk));
        assert!(infos
            .iter()
            .any(|item| !item.supports_cjk && item.supports_latin));
    }
}
