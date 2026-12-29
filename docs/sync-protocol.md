# WebDAV 元数据同步协议

本文说明当前工作区中的 WebDAV 同步实现。同步默认关闭，用户在「设置 → WebDAV 同步」中主动启用后，才允许向指定服务器发送同步元数据。它不依赖 HOMURA 专用服务端；当前没有 S3 适配器或专用 Docker 服务端。

## 同步范围

| 数据 | 是否同步 | 说明 |
| --- | --- | --- |
| 阅读进度 | 是 | 页索引、总页数、整体比例、章节索引、章节内比例及更新时间 |
| 收藏 | 是 | 每本作品的收藏 / 取消收藏状态 |
| 书库 | 是 | 稳定 ID、名称、创建时间及作品归属 |
| 原文件、正文、图片和封面 | 不上传 | 可自行导入本机；也可只读浏览 WebDAV 目录并在线阅读 |
| 设备排版与偏好 | 否 | 字号、字体、行距、页边距、方向、单双页、主题等仍由本机保存 |
| 本机路径与文件句柄 | 否 | 不进入远端文档 |

书库名称、内容指纹、进度和收藏状态会出现在服务器上的 JSON 文档中。HTTPS 保护传输，当前没有对同步文档做端到端加密。

## 配置与使用

1. 在 WebDAV 服务器上预先创建一个目录，确认账号拥有读取和写入权限。
2. 在各设备导入相同原文件，打开「设置 → WebDAV 同步」，填写该目录的地址、用户名及密码或应用专用密码。地址不能包含账号、密码、查询参数或片段，应填写最终地址，不能依赖重定向。
3. 保存设置后可点「测试连接」。测试仅执行读取；远端文件不存在时也可通过，写入权限及服务器条件写入行为要在实际同步时验证。
4. 在「同步偏好」中将「进度与合集同步」设为「手动」（仅点击「立即同步」时发送数据）或「自动」（应用运行且网络可用时自动同步）；默认为「停用」，若希望先测试再发送数据，可保持「停用」。
5. 有认证的连接在原生环境重启后可通过应用私有凭据文件自动恢复已保存的密码；纯 Web 环境绝不在 `localStorage` 明文保存密码（历史残留字段会在读取后自动剥离），密码仅留存在当前会话内存中。移除连接时同时清除会话与原生凭据，不会进入同步数据库或远端同步文档。

连接地址、用户名、启用状态和自动同步偏好保存在 `localStorage` 中；移除此设备的连接会清除连接配置、会话密码与原生凭据，不删除本机作品或服务器文档。原有同步工作状态仍保留在本机独立数据库中。

自动同步依赖应用运行且网络可用。应用会观察本机元数据更改，并在恢复联网、窗口获得焦点或重新可见等时机尝试同步；它不是 Android 后台常驻服务。

## 内容身份与匹配

普通文件按原始字节计算 SHA-256，身份格式为 `sha256:` 加 64 位小写十六进制摘要。本机书籍 ID、文件名、导入时间不参与匹配。因此，同一文件改名后仍可匹配；内容相近但字节不同的 EPUB 版本、重新打包的压缩包不会自动归为同一本书。

图片文件夹先为每个文件计算摘要，再将 `[相对路径, 文件摘要]` 按相对路径排序，以其 JSON 的 UTF-8 字节计算整体 SHA-256。顶层文件夹改名不影响身份，内部相对路径或文件内容变化会改变身份；重复路径及越界路径会被拒绝。

浏览器按块读取文件计算摘要，Tauri 可用原生命令流式计算应用私有源文件的摘要。暂时不可读取的源文件保持待识别，其他作品仍可同步，后续再重试。

内容指纹会在本机缓存。桌面外部文件句柄每次通过同一份 `File` 快照检查大小与修改时间，属性变化时重新计算摘要；保留大小和修改时间的等长外部改写无法仅靠这一检查发现。原生原位置引用也会检查大小与修改时间，缺少修改时间时重新计算摘要。AppData、OPFS 与 Blob 副本按应用管理的不可变来源复用缓存。

只有在本机存在匹配作品时，远端进度、收藏和归属才会应用到该作品。仅远端存在的作品记录会保留，不会生成没有原文件的本机书籍。首次导入产生的默认未收藏、空进度和未归属状态不会直接抹掉已有远端记录。

## 文档与逻辑版本

一个目录使用一个固定文件：`homura-sync-v1.json`。它是 UTF-8 JSON，顶层结构为：

```json
{
  "schemaVersion": 1,
  "records": [
    {
      "kind": "favorite",
      "key": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "version": { "counter": 7, "deviceId": "device_A" },
      "value": true
    }
  ]
}
```

每条记录由 `kind:key` 唯一定位，分别保存下列逻辑字段：

| `kind` | `key` | `value` |
| --- | --- | --- |
| `progress` | 作品内容指纹 | 便携阅读进度对象 |
| `favorite` | 作品内容指纹 | `true` 或 `false` |
| `collection` | 稳定书库 ID | `{ title, createdAt }` |
| `membership` | 作品内容指纹 | 一个书库 ID，或表示移出的 `null` |

每次已观察到的本地字段更改都会推进逻辑计数器。合并同一条记录时，先比较 `counter`，相同则按 `deviceId` 字典序决胜；设备时钟和阅读比例不决定覆盖顺序。`progress` 对象作为一条记录合并，不逐个比较它内部的页码字段，也不自动选择读得更远的一方。

删除书库、清空进度等使用 `deleted: true, value: null` 的墓碑记录，参与相同的版本比较；取消收藏用 `false`，移出书库用 `null`。相同版本出现不同值时使用确定性规则，墓碑优先，保证合并收敛。当前不会自动清理墓碑；不要手工删除记录来表示删除，否则离线设备保留的旧记录可能重新出现。

作品归属单独记录，最多指向一个书库，维持本机「每本作品最多属于一个书库」的约束。删除书库不删除书籍原文件。单独移除本机书籍也不会要求其他设备删除原文件。

书库层级（`parentId`）与导入目录键（`importFolderKey`）属于本机私有元数据，不写入同步文档；`collection` 记录只同步名称与创建时间。合并远端记录时保留本机层级，并自动断开指向已删除书库的父级引用。

进度只包含位置数据，导出和应用时均保留设备自己的排版设置。不同屏幕和排版可能改变分页，因此页码不保证逐页一致；当前没有跨版本正文锚点。同步不会把正在打开的作品强制跳到远端位置。

## 网络与并发

同步按「读取远端 → 观察本地更改 → 合并 → 应用本机元数据 → 条件写入远端」进行。本地应用和远端提交不是跨设备事务；远端写入失败时会显示错误，保留本地同步状态供重试。

- 元数据同步仅对固定文件执行 `GET` / `PUT`，不执行 `MKCOL` 或删除远端文档。下述远程阅读独立使用只读目录与 Range 请求。
- `GET` 返回 `404` 表示首次同步。创建时使用 `If-None-Match: *`，防止覆盖另一设备刚创建的文件。
- 已有文件必须返回强 `ETag`（兼容标准带双引号格式及坚果云等 WebDAV 返回的未加引号安全版本标识）。弱 ETag（`W/`）或缺失 ETag 都会停止同步，不能降级为无条件覆盖。原生请求携带 `Accept-Encoding: identity`，避免代理层按需压缩导致强 ETag 降级为弱 ETag。
- 更新默认原样回传 `If-Match: <ETag>`。服务器返回 `409` / `412` 时重新读取：远端版本变化后重新合并并有限重试；若远端返回的是未加引号的 ETag 且版本未变化，会额外尝试一次带双引号的 `If-Match: "<ETag>"` 条件写入，仍被拒绝则直接报告条件写入失败。
- 同步期间出现本地编辑时会重新读取并核对本机快照；同步工作状态也以本地修订号防止并发写入相互覆盖。浏览器支持时还会使用 `navigator.locks` 协调同源页面。
- 同步文档上限为 8 MiB、50,000 条记录；严格验证协议版本、字段、类型和数值范围，超限或无效文档会停止同步。单次网络请求超时为 30 秒。

服务器必须正确实现强 ETag 和条件写入语义。只有文件存储 API、忽略 `If-Match` 的反向代理或直接使用 S3 URL，不能视为已兼容此协议。

## HTTPS、浏览器 CORS 与原生请求

连接默认使用 HTTPS。`localhost`、`127.0.0.1` 和 `[::1]` 也可使用 HTTP 进行本机测试。认证使用用户名 / 密码构造 Basic Authorization，不把凭据嵌入 URL，不携带浏览器 Cookie。

浏览器版走 `fetch`，服务器及反向代理需要按实际应用来源配置 CORS：

- 允许该来源执行 `GET`、`PUT`，并处理 `OPTIONS` 预检。
- 允许请求头 `Authorization`、`Content-Type`、`If-Match`、`If-None-Match`。
- 使用 `Access-Control-Expose-Headers: ETag` 暴露响应 ETag；仅允许请求 ETag 并不足以让浏览器读取它。
- 让鉴权、错误响应及首次文件不存在的响应也保留所需跨域头。

Tauri 应用使用 Rust 原生 HTTP 命令，不受浏览器 CORS 约束；原生请求失败后不会静默回退浏览器。此通道执行固定文件、限额和条件写入限制，并沿用 WebView 的 CSP 网络白名单。

桌面和 Android 的连接配置可按规范化的目录地址与账号保存以下设置。这些设置仅存于本机私有凭据文件，目录、端口、协议或账号变化后需重新授权。

- **局域网 HTTP**：需显式开启。仅直连 IPv4 私有地址或 IPv6 ULA，域名的所有解析地址都须属于上述范围。账号、密码和内容通过明文传输。关闭该设置可撤销授权。
- **自定义证书**：可导入单份 PEM 或 DER 格式的自签服务器证书或私有 CA。该连接使用导入证书作为信任根，仍校验服务器名称、有效期和 TLS 握手。移除证书后恢复默认信任。
- **Android 局域网权限**：Android 17 及以上按系统提示授予局域网访问权限，供已配置的内网 WebDAV 使用。

## 本机存储与验证边界

书架、原文件与进度仍以原有 `homura_shelf` IndexedDB 为本机依据，原生 SQLite 保持元数据镜像职责。同步文档、比较基线、指纹及修订号保存在独立的 `homura_sync` IndexedDB，按规范化目录地址和用户名区分连接。同步应用元数据时保留设备排版，并遵守原有 SQLite dirty 标记与重建顺序。

当前已有内容指纹、模型校验、合并、离线更改、冲突重试与 WebDAV 传输等自动化用例，以及浏览器界面检查；这些检查不等于真实服务器兼容性认证。**真实 NAS / WebDAV 服务部署及 Android 设备上的完整同步链路仍未实测**，包括证书、反向代理、网络切换、系统挂起和多设备长期运行。上线使用前需在目标环境验证读取、首次创建、条件更新及并发冲突行为。

实现入口：[`syncModel.ts`](../src/services/syncModel.ts)、[`syncIdentity.ts`](../src/services/syncIdentity.ts)、[`syncSnapshot.ts`](../src/services/syncSnapshot.ts)、[`syncEngine.ts`](../src/services/syncEngine.ts)、[`syncPersistence.ts`](../src/services/syncPersistence.ts)、[`webdav.ts`](../src/services/webdav.ts)、[`webdavBooks.ts`](../src/services/webdavBooks.ts)、[`remoteBooks.ts`](../src/services/remoteBooks.ts)、[`remoteBookSource.ts`](../src/services/remoteBookSource.ts)、[`remoteZip.ts`](../src/services/remoteZip.ts)、[`sync.ts`](../src/stores/sync.ts)。

## 远程目录与在线阅读

「刷新远程书目」通过目录查询批量添加轻量引用，可选择在启动或保存连接时自动刷新。扫描最多访问 128 个目录、向下 4 层并收录 500 本书，超限时仍可手动浏览和添加。默认开启「按远程目录创建合集」，与本地文件夹导入一致：WebDAV 同步目标目录本身对应书架首页（直属书籍直接平铺在首页），仅按其子目录层级自动创建/复用顶级与嵌套子合集归类云端书籍；子目录合集继续使用基于规范化目录与账号的确定性 ID 与本地 `importFolderKey` 复用，保留用户重命名与手动移入其他自定义合集的归属。启动或刷新时若检测到旧版生成的目标目录根合集，会离线自动解包其中的直属远程书与受管子合集，并在旧根合集彻底为空时移除（保留用户手动加入的本地书或自定义子合集）。刷新保留未找到的本地书目与阅读记录，手动移除的云端书可在设置中恢复。可见书籍的封面与元数据按需加载，只有打开书籍时才读取 TXT / Markdown 正文。

「设置 → WebDAV 同步 → 远程书籍」复用已保存的目录、用户名与当前会话密码。仅浏览和阅读不要求启用元数据同步，也不要求服务器提供写权限。点击「浏览目录」可在抽屉中打开远程目录浏览，支持进入子目录、返回上一级和刷新；目录通过 WebDAV `PROPFIND`（`Depth: 1`）读取，只显示支持的书籍和文件夹。

- EPUB、CBZ、ZIP：先用 HTTP Range 读取 ZIP 中央目录，再读取正文、封面或当前页面所需的条目。兼容单卷 ZIP64、Store / Deflate，拒绝加密包、越界路径、超限目录和条目。EPUB 小说沿用现有分页，需要加载章节正文与排版所需的插图；漫画图片按页读取。
- PDF：pdf.js 使用自定义 Range 传输，关闭自动预取和连续下载，页面仍使用现有按页渲染与 24 页位图缓存。
- TXT / Markdown：按 2 MiB 分片通过 HTTP Range 读取并分页，支持复用云端分块缓存（桌面端上限 128 MiB、Android 上限 64 MiB），不保存整本原文件。
- MOBI / PRC / AZW / AZW3 / KF8：已开放远程按需读取（受 `NATIVE_MOBI_MAX_BYTES` 安全上限保护；超出上限的远程文件需先离线下载到本地后再阅读）。

直接在线阅读创建临时会话；也可点「添加到书架」，在 `books` / `sources` 保存轻量书目、封面缩略图和云端引用，并在书本封面显示「云端」标签。两种方式都不写 AppData / OPFS / IndexedDB 原文件副本。阅读所需的字节和页面位图会进入内存，因此「无需下载」指无需先下载整本并存档，并非没有网络传输。云端引用不包含密码，重启后根据当前 WebDAV 设置与会话密码重新连接；连接不匹配或未填写密码时会提示到设置处理。移除云端书只移除本机引用，不会删除服务器文件。进度与排版使用连接目录、用户名和远端地址的稳定摘要在本机记忆；它们不参与基于原文件内容指纹的跨设备元数据匹配。关闭阅读器后清理会话及页面资源，重新打开需要网络和有效会话密码。

服务器须支持 `206 Partial Content` 与正确的 `Content-Range`；忽略 Range 返回 `200` 时立即停止，不回退整本下载。单次 HTTP Range 请求上限 8 MiB、30 秒超时（超出 8 MiB 的逻辑读取自动拆分为 2 MiB 分片）；ZIP 条目压缩后上限 64 MiB，图片解压后上限 256 MiB，单个文本条目上限 16 MiB（EPUB 文本总计上限 32 MiB），中央目录上限 16 MiB / 20,000 条。提供强 ETag 时用 `If-Match` 固定版本，否则在提供有效 Last-Modified 时使用 `If-Unmodified-Since`；缺少二者时只能核对范围与总长度，无法检测保持文件长度不变的远端改写。

EPUB、CBZ、ZIP、PDF 及 TXT / Markdown 使用 Range 响应中的强 ETag 或未加引号的版本标识（字母、数字、下划线或连字符）复用本机已读取的字节区间。使用未加引号的标识时，每个新下载的分块都必须返回与探针相同的标识。分块保存在内存和独立 IndexedDB 缓存中，持久缓存默认上限为 256 MiB，可在 WebDAV 设置中调整上限或清空。每次打开仍会向服务器核对版本。只有弱 ETag、修改时间或文件大小时按需重新读取。

浏览器服务端还须允许 `PROPFIND`、`Depth`、`Range`、`If-Match`、`If-Unmodified-Since`，并暴露 `Content-Range`、`ETag`、`Last-Modified`、`Content-Length`、`Retry-After`。返回 HTTP 429 或 503 时，读取会进行有限次数的退避重试。Tauri 通过只读原生命令访问，不放宽 WebView CSP。原生命令仍限制为同源配置目录内的 URL，禁止重定向、编码分隔符、双重编码和路径穿越。

验证使用自动化用例和本机模拟 WebDAV；真实 NAS、真实大书和 Android 设备在线阅读仍需分别验证。

## Google Drive 远程书籍与元数据同步

原生桌面端与 Android 端额外支持接入 Google Drive（纯 Web 端暂不接入），与 WebDAV 书架条目**同时并存**、互不覆盖。除只读目录浏览、在线阅读、云端书架入架与按目录建合集外，第二期起还支持通过隐藏的 `appDataFolder` 空间同步阅读进度、收藏与合集，以及三空间导航与远端搜索。

- **鉴权方式（BYO 与自用内置）**：同时支持两种方式（统一入口自动识别 JSON 文件或直接粘贴 JSON 文本），也可在个人或自有构建中将凭据放到已 gitignore 的项目根目录 `.homura-gdrive.json`，或在 GitHub Actions 仓库 Secret 中配置可选的 `HOMURA_GDRIVE_CREDENTIALS_JSON`（未配置时自动安全降级，不影响公开 fork 构建），由 `src-tauri/build.rs` 编译期注入实现一键「登录 Google / 一键连接」。新授权统一申请 `drive.readonly` + `drive.appdata` 权限；旧版仅含 `drive.readonly` 的 OAuth 凭据仍可正常只读浏览与阅读，无需强制重新登录，仅在开启元数据同步时引导补充授权。**注意**：OAuth 桌面应用客户端仅标识应用本身，每位用户登录后仅访问各自账号的云盘且互不共享；服务账号 JSON 绑定具体机器人私钥，仅限个人私用，切勿打入公开发布包。
  1. **服务账号 JSON（推荐个人自用）**：导入 `"type": "service_account"` 密钥，由 Rust 端使用 `ring` 签发 RS256 JWT 直接换取短期 Access Token，无需 OAuth 同意屏幕、浏览器回跳或 7 天续签；在 Google Drive 中将书库文件夹共享（查看者）给服务账号邮箱即可，默认根目录为「已共享目录（`shared`）」。
  2. **OAuth 桌面应用 JSON**：导入 `"installed"` 客户端或手填 Client ID / Secret，桌面与 Android 统一通过临时 `127.0.0.1:<随机端口>` 回环 + PKCE 完成授权；Android 端调用系统浏览器并附带轻量回跳 Scheme（`com.homura.reader://oauth-done`）拉回前台。
- **浏览器交互向导（可选）**：通过 `gdrive_start_guide` / `gdrive_stop_guide` 在临时 `127.0.0.1:0` 端口托管零外链交互向导页（复用 `CallbackTheme` 主题与中英日三语），支持中英对照步骤勾选、拖拽 / 选文件 / 粘贴 JSON 回传 HOMURA（`POST /import`）并一键续接 PKCE 登录（`POST /start-oauth`）。向导服务单实例运行、15 分钟无操作自动回收（最长 30 分钟），所有请求严格校验 `Host`，变更接口额外校验同源 `Origin` 与一次性 256-bit `X-Homura-Token` 请求头、请求体上限 `32 KiB`，且不返回任何私钥或 `client_secret`；导入与授权完成后通过 `gdrive-status-updated` 事件即时刷新前端状态，并在 OAuth 成功后自动关闭向导监听。
- **凭据与网络边界**：OAuth 客户端配置、Refresh Token 与服务账号私钥仅保存于应用私有文件 `homura-gdrive-credentials.json`（Unix `0o600` 原子写，拒绝前端 `fs:scope` 直接读写，私钥绝不返回 WebView），Access Token 仅驻留内存并自动刷新。`about.get` 同步拉取 `photoLink` 与 `storageQuota(limit,usage)`（复用 `drive.readonly`，不新增 scope），Google 头像由 Rust 端经系统代理校验域名（仅 `*.googleusercontent.com` / `*.google.com`、非 SVG 图片、`<= 256 KiB`）后以 `data:` URI 私有缓存至 `homura-gdrive-avatar.json`（同样拒绝前端 `fs:scope` 直接读写，随解绑/换客户端清理），不放宽 WebView CSP `img-src`。原生请求仅访问 Google 官方固定 HTTPS 域名，复用桌面/Android 系统代理。
- **书目身份与共享缓存**：书籍引用使用 `kind: 'gdrive'`，以 `(accountSub, fileId)` 计算稳定的 `gdrive_<sha256>` ID（网盘内改名或移动目录不丢本机进度与收藏）。读取走 `alt=media` + 严格 `HTTP 206` Range（拒绝 `200` 整包），以 `md5Checksum`（缺失回退 `version` + `size`）作为分块缓存版本键，与 WebDAV 共用 `homura_remote_cache` 缓存池；解绑时按 `webdav_` / `gdrive_` 前缀分别清理缓存，保留书架条目与阅读进度。
- **三空间目录浏览与远端搜索**：OAuth 模式支持切换「我的云端硬盘（`root`）」「共享云端硬盘（`gdrive_list_drives`，全部目录查询统一携带 `supportsAllDrives=true` & `includeItemsFromAllDrives=true`）」「与我共享（`shared`）」三空间；服务账号模式支持「已共享目录」与「共享云端硬盘」。浏览抽屉支持 400 ms 防抖远端搜索（`gdrive_search_files`），直接在线阅读或加入书架；选目录模式下停留在虚拟共享盘列表时禁用确认，进入具体共享云端硬盘或其子目录即可设为书籍根目录。扫描限额与按子目录建合集规则与 WebDAV 保持一致（128 个目录、4 层深度、500 本书）。若 OAuth 应用处于 Testing 状态，Refresh Token 可能每 7 天过期，重新登录即可恢复。
- **Google Drive 元数据同步（`appDataFolder`）与双端互斥**：
  - 将 `homura-sync-v1.json` 读写于账号私有的 `appDataFolder` 空间（单文件上限 8 MiB，不污染用户可见云盘目录）；独立使用 `gdrive:<accountSub>` 本地工作状态。
  - **云端书籍身份键**：Google Drive 模式下同步记录键同时兼容 `sha256:<64hex>`（本地文件）与 `gdrive:<64hex>`（Google Drive 云端书直接映射 `gdrive_<64hex>` ID，无需读取源文件或计算哈希，无论是否已离线缓存均可跨设备同步进度、收藏与合集归属）。WebDAV 模式继续排除全部云端书籍，确保 `homura-sync-v1.json` 对旧版 WebDAV 客户端 100% 向后兼容。
  - **并发创建去重与冲突检测**：读取按 `createdTime asc` 返回全部同名副本，前端使用 `mergeSyncDocuments` CRDT 确定性合并，保留最旧文件为规范 ID，写入时先核对 `headRevisionId` / `version` 与 `trashed`（不一致返回 `GDRIVE_SYNC_CONFLICT` 触发重读合并），规范写入成功后尽力清理多余重复副本 ID。
  - **双同步后端互斥**：同一时刻仅启用一个元数据同步后端（WebDAV 或 Google Drive）。开启其中一个时会自动暂停另一个（保留其服务器地址、凭据与已入架远程书目不受影响），并通过 `navigator.locks('homura-metadata-sync')` 协调多标签页。

## OneDrive 远程书籍与元数据同步

原生桌面端与 Android 端额外支持接入全球版 Microsoft OneDrive（纯 Web 端与 21Vianet 世纪互联暂不接入），与 WebDAV、Google Drive 书架条目**同时并存**、互不覆盖。

- **两步最小权限授权（PKCE 公共客户端）**：仅支持 Microsoft Entra ID 公共客户端 + `127.0.0.1:<随机端口>/callback` 回环 + PKCE S256（无 `client_secret`，无服务账号，无本地 HTML 向导页）；Android 端通过系统浏览器授权并由 `com.homura.reader://oauth-done` 拉回前台。内置公共 Client ID 通过 `HOMURA_ONEDRIVE_CLIENT_ID` 环境变量或已 gitignore 的 `.homura-onedrive.json` 在 `src-tauri/build.rs` 编译期注入，未配置时也支持用户在「高级：自定义 Client ID」中自填 UUID。
  1. **首次只读登录**：请求 `https://login.microsoftonline.com/common/oauth2/v2.0/...`，仅申请 `Files.Read User.Read offline_access` 权限，支持浏览并在线阅读「我的文件」与「与我共享」。
  2. **按需增量升级（仅个人版）**：个人版账号启用进度与合集同步时，引导补充授权并跳转 `https://login.microsoftonline.com/consumers/oauth2/v2.0/...`（附带 `login_hint`），申请 `Files.Read Files.ReadWrite.AppFolder User.Read offline_access`，读写账号隔离的 `approot` 应用空间而不申请全盘写权限。
- **`driveType` 区分与工作/学校账号边界**：登录后通过 `/me/drive` 识别 `driveType`（`personal` / `business` 等）。工作或学校（`business`）账号不支持独立 `approot` 应用空间，界面会禁用「进度与合集同步」并引导改用个人版 OneDrive、Google Drive 或 WebDAV，后端同步接口也会直接拒绝（`ONEDRIVE_BUSINESS_APPDATA_UNSUPPORTED`）。
- **凭据、头像与 `@microsoft.graph.downloadUrl` 安全边界**：Refresh Token 仅保存于应用私有文件 `homura-onedrive-credentials.json`（Unix `0o600` 原子写，拒绝前端 `fs:scope` 直接读写），Access Token 仅驻留内存并提前 60 秒刷新。头像通过 `/me/photo/$value` 拉取并校验为非 SVG 图片（`<= 256 KiB`），以 `data:` URI 私有缓存至 `homura-onedrive-avatar.json`（同样拒绝前端 `fs:scope` 读写，解绑/换客户端清理）。远程读取与分片下载严格保持 `reqwest::redirect::Policy::none()`，绝不向预签名 `@microsoft.graph.downloadUrl` 发送 Microsoft Graph `Authorization` 请求头；下载 URL 须为 HTTPS、无 userinfo 且命中微软官方域名后缀白名单（`.1drv.com`、`.sharepoint.com`、`.sharepoint-df.com`、`.storage.live.com`、`.live.com`、`.microsoftpersonalcontent.com`、`.svc.ms`、`.onedrive.com`），按 `(driveId, itemId)` 在内存缓存 40 分钟，遇 `401`/`403`/`410` 时清缓存并刷新一次元数据后重试；严格要求 `HTTP 206 Partial Content` 与有效 `Content-Range`（拒绝 `200` 整包），单次请求上限 8 MiB、超时 30 秒，对 `429`/`503` 执行有限退避重试。
- **双空间浏览、书目身份与共享缓存**：书籍引用使用 `kind: 'onedrive'`，以 `['onedrive', accountId, driveId, itemId]` 计算稳定的 `onedrive_<sha256>` ID；目录浏览器使用 `encodeOneDriveBrowserKey` / `parseOneDriveBrowserKey` 携带 `driveId` 以兼容跨盘共享文件夹，提供「我的文件（`root`）」「与我共享（`shared`）」双空间及防抖远端搜索。分块缓存共用 `homura_remote_cache`（使用 `onedrive_` 前缀，解绑时仅清理该前缀），保留书架条目与阅读进度。
- **OneDrive 元数据同步（`approot`）与三端互斥**：
  - 将 `homura-sync-v1.json` 读写于账号隔离的 `/me/drive/special/approot:/homura-sync-v1.json`（单文件上限 8 MiB），使用独立 `onedrive:<accountId>` 本地工作状态。读取时先获取元数据与 `eTag` / `@microsoft.graph.downloadUrl`（`404` 视作首次同步），写入使用 `If-Match: <etag>` 或 `If-None-Match: *`，遇 `409`/`412` 返回 `ONEDRIVE_SYNC_CONFLICT` 触发重读合并。
  - **同步键兼容范围**：为保证旧版客户端完全兼容，三端键范围分层控制——WebDAV 仅同步 `sha256:`（本地文件）；Google Drive 同步 `sha256:` + `gdrive:`；OneDrive 同步 `sha256:` + `onedrive:` + `gdrive:`（同时覆盖本地、OneDrive 与 Google Drive 云端书）。
  - **三端互斥**：同一时刻仅允许启用一个元数据同步后端（WebDAV / Google Drive / OneDrive）；开启任一后端会自动暂停另外两个（保留其配置、凭据与已入架书目），并继续通过 `navigator.locks('homura-metadata-sync')` 协调多标签页。

## 云端书籍一键离线下载与释放本地副本

WebDAV、Google Drive 与 OneDrive 云端书架条目均支持在书本详情页或批量操作栏一键「离线下载」或「移除本地副本」：

- **下载与限额**：按 2 MiB 分片顺序下载（支持实时进度与取消，取消或失败自动清理残留文件），单书上限桌面端 `2 GiB`、Android 端 `512 MiB`。原生端写入 AppData `offline/`（`offlineNativePath`），纯 Web 端写入 OPFS `offline/`（`offlineOpfsPath`），保留原云端书籍 ID、进度、收藏与合集归属。
- **严格离线打开**：存在 `offlineNativePath` 或 `offlineOpfsPath` 时，打开书籍直接走本地文件管线（**零网络请求**，即使 WebDAV 未连接或 Google Drive 授权失效也可正常阅读）。若本地副本意外丢失或损坏，直接报错提示移除后重下，不静默回退联网。
- **释放与删书清理**：移除本地副本仅删除本机离线文件并清除来源上的离线字段，书籍仍保留为云端条目；从书架删除云端书时会同时清理其本地离线副本（绝不删除远端服务器或云盘文件）。封面角标以实心云图标区分「已离线」与纯「云端」。
