use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs, io::Write, path::PathBuf};
use tauri::{AppHandle, Manager};

fn filename(asset_id: &str) -> Result<String, String> {
    let suffix = asset_id.strip_prefix("native-").unwrap_or_default();
    if suffix.len() != 32 || !suffix.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("NATIVE_SECURITY_LIMIT: 背景标识无效".into());
    }
    Ok(format!("{asset_id}.webp"))
}

fn background_path(app: &AppHandle, asset_id: &str) -> Result<PathBuf, String> {
    let name = filename(asset_id)?;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("homura-backgrounds");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(name);
    if dir.is_symlink() || path.is_symlink() {
        return Err("NATIVE_SECURITY_LIMIT: 背景路径无效".into());
    }
    Ok(path)
}

#[tauri::command]
pub async fn save_background(app: AppHandle, asset_id: String, webp: String) -> Result<(), String> {
    let path = background_path(&app, &asset_id)?;
    if webp.len() > 16 * 1024 * 1024 {
        return Err("NATIVE_LIMIT_EXCEEDED: 背景文件过大".into());
    }
    let bytes = STANDARD.decode(webp).map_err(|e| e.to_string())?;
    let reader =
        image::ImageReader::with_format(std::io::Cursor::new(&bytes), image::ImageFormat::WebP);
    let (w, h) = reader.into_dimensions().map_err(|e| e.to_string())?;
    let limit = if cfg!(target_os = "android") {
        1920
    } else {
        2560
    };
    if w.max(h) > limit {
        return Err("NATIVE_LIMIT_EXCEEDED: 背景尺寸过大".into());
    }
    let mut file = fs::File::create_new(&path).map_err(|e| e.to_string())?;
    if let Err(e) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(e.to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn resolve_background(app: AppHandle, asset_id: String) -> Result<PathBuf, String> {
    let path = background_path(&app, &asset_id)?;
    if !path.is_file() {
        return Err("背景文件不存在".into());
    }
    Ok(path)
}

#[tauri::command]
pub async fn delete_background(app: AppHandle, asset_id: String) -> Result<(), String> {
    match fs::remove_file(background_path(&app, &asset_id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_revision_ids_are_file_names() {
        let id = "native-0123456789abcdef0123456789abcdef";
        assert_eq!(filename(id).unwrap(), format!("{id}.webp"));
        for invalid in [
            "../private",
            "native-",
            "native-0123456789abcdef0123456789abc/ef",
        ] {
            assert!(filename(invalid).is_err());
        }
    }
}
