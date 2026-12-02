const COMMANDS: &[&str] = &["setAppearance", "captureSnapshot"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
