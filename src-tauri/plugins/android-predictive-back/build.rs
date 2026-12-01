const COMMANDS: &[&str] = &["enable", "disable", "supported", "moveToBackground"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
