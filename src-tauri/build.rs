fn main() {
    // 图标更新也要重编译 Windows 资源，避免只更新页面图标、EXE 仍沿用旧缓存。
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");

    // Android 15+ 的 16 KB 页设备要求 native 库 ELF LOAD 段按 16 KB 对齐，
    // 否则安装 / 启动时系统会弹「不符合 16 KB 对齐」兼容性警告（Google Play 上架也强制）。
    // 经 NDK 26 的 clang/lld 链接时默认仍是 4 KB，这里显式提高；32 位 armv7 没有 16 KB 页设备，不处理。
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    if target_os == "android" && (target_arch == "aarch64" || target_arch == "x86_64") {
        println!("cargo:rustc-link-arg=-Wl,-z,max-page-size=16384");
        println!("cargo:rustc-link-arg=-Wl,-z,common-page-size=16384");
    }

    // 支持个人自用构建通过本地 gitignore 的 .homura-gdrive.json 或环境变量编译期注入凭据。
    // 公开构建无该文件时写入空文件，确保 include_str! 始终可编译且不泄露任何个人密钥。
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("missing CARGO_MANIFEST_DIR");
    let local_gdrive_path = std::path::Path::new(&manifest_dir).join("../.homura-gdrive.json");
    println!("cargo:rerun-if-changed={}", local_gdrive_path.display());
    println!("cargo:rerun-if-env-changed=HOMURA_GDRIVE_CREDENTIALS_JSON");
    let out_dir = std::env::var("OUT_DIR").expect("missing OUT_DIR");
    let builtin_path = std::path::Path::new(&out_dir).join("homura-gdrive-builtin.json");
    let builtin_json = std::env::var("HOMURA_GDRIVE_CREDENTIALS_JSON")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| std::fs::read_to_string(&local_gdrive_path).ok())
        .unwrap_or_default();
    std::fs::write(builtin_path, builtin_json).expect("failed to write builtin gdrive json");

    // OneDrive 公共客户端 ID 可通过本地 gitignore 的 .homura-onedrive.json 或环境变量注入；
    // 无配置时写入空文件，确保 include_str! 始终可编译且不泄露个人配置。
    let local_onedrive_path = std::path::Path::new(&manifest_dir).join("../.homura-onedrive.json");
    println!("cargo:rerun-if-changed={}", local_onedrive_path.display());
    println!("cargo:rerun-if-env-changed=HOMURA_ONEDRIVE_CLIENT_ID");
    let onedrive_builtin_path =
        std::path::Path::new(&out_dir).join("homura-onedrive-builtin.txt");
    let onedrive_builtin = std::env::var("HOMURA_ONEDRIVE_CLIENT_ID")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| std::fs::read_to_string(&local_onedrive_path).ok())
        .unwrap_or_default();
    std::fs::write(onedrive_builtin_path, onedrive_builtin)
        .expect("failed to write builtin onedrive client id");

    tauri_build::build()
}
