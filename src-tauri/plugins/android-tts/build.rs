const COMMANDS: &[&str] = &[
    "setEventChannel",
    "init",
    "listVoices",
    "speak",
    "pause",
    "resume",
    "stop",
    "updateMetadata",
    "setPlaybackState",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
