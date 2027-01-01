# docs/coding-standards.md — 审校判断准则

> 本文件供 Review / Verifier 阶段阅读，仅保留静态检查（`check:arch`、`typecheck`、`tests/i18n.test.mjs`、`tests/tauriNativePermissions.test.mjs`）无法兜底的跨文件语义判断。

## 1. 跨 Store 与生命周期一致性

- **跨 Store 状态判断前先等待初始化**：一个 Store 读取或切换另一 Store 的状态（如 WebDAV 与 Google Drive 元数据同步互斥）时，必须先 `await peer.initialize()`，避免冷启动时读取到默认初始值而双开冲突。
- **断开 / 解绑 / 切换账号必须复位派生开关**：`disconnect()`、清空配置或更换账号时，须同步清除内存状态与 `localStorage` 中对应的同步开关（如 `syncEnabled`），防止日后重连或启用另一后端时触发过期行为。
- **补授权或重登成功后立即恢复挂起任务**：涉及权限升级（如 OAuth 补齐 `drive.appdata`）时，授权成功后应立即触发一次 `captureChanges()` / 调度同步，不要要求用户额外重启或手动再点。

## 2. 离线优先与错误传播一致性

- **离线副本严格直读本地**：已离线的云端书籍打开时必须优先直读本地离线副本，绝不因断网或认证过期悄悄回退网络；副本缺失或损坏时应明确抛错引导用户移除副本或重下。
- **原生错误拒绝分支统一语义**：涉及 `!shouldFallbackNativeArchive(err)` 或安全/限额拒绝分支时，必须与当前来源契约保持一致地传播错误（如走 `failOfflineOrNull()`），禁止静默 `return null` 吞掉故障。

## 3. 原生独立 HTML 页面质量基线

- Rust 内联 HTML（如 `gdrive_oauth.rs` 回调页、`gdrive_guide.rs` 交互向导）须遵循：
  - 零外链，色彩值严格经 `sanitize_hex_color` 校验，用户文本严格经 `html_escape` 转义；
  - 完整适配浅色、深色、纯黑模式与 `prefers-reduced-motion`，提供规范 `:focus-visible` 环；
  - 按平台分流返回动作（桌面端唤回主窗口 + 安全关闭标签页提示；Android 端保留自定义 Scheme 返回按钮）；
  - 修改后运行 `npm run preview:gdrive-html` 生成 `/tmp/homura-gdrive-preview/*.html` 并截图目测确认。

## 4. 跨层契约与重构连带检查

- 新增、重命名或修改 Tauri 命令时，核对 `src-tauri/src/lib.rs` 注册名、`permissions/*.toml`、`capabilities/default.json`、前端 `invoke*` 参数 camelCase 与错误码 1:1 对齐。
- 新增、修改 IndexedDB 对象仓库、索引或 `DB_VERSION` 时，`onupgradeneeded` 必须对每个旧版本幂等补建全部仓库与索引；缺失仓库时不得把写入静默降级为成功并仍向界面回报成功，且须补一条从旧版本升级的回归测试（`tests/helpers/fakeIndexedDb.mjs` 支持版本升级、缺仓库/缺索引与连接失效注入）。
- 删改或重命名组件/导出类型时，同步检查 `stories/` 与相关测试夹具。
- 面向用户的报错文案在 Store 弹 Toast 时须经过 `t(...)`，不要把原始中文错误串绕过翻译层直接传给 `toast.error`。
- 控件辅助文案保持克制：仅在存在不可预期副作用或破坏性后果时补充说明，省略显而易见的功能复述；代码注释仅解释非显而易见的意图、边界或取舍，省略对类型与命名的复述。
- 更新本地离线可下载资产（`tts_local.rs` / `tts_local_llama.rs`）时，优先钉死不可变 tag 或 commit URL；若上游仅提供滚动 tag，须记录上游更新日期、保留旧版官方 SHA-256 兼容缓存镜像与本地手动导入，并核对镜像子域重定向边界（离线/在线机械检查见 `check:arch` 与 `check:tts-assets`）。
- 新增或修改前端 `fetch()`、`Worker` 或媒体资源加载路径（含 `blob:`、`data:`、`asset:` 及站外域名）时，核对 `src-tauri/tauri.conf.json` 的 `csp` 与 `devCsp` 对应指令是否放行；避免对已持有的 `Blob` 经 `URL.createObjectURL` 后再 `fetch(blob:)` 回读，Node 单测须在边界模拟拒绝策略。
