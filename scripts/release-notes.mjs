import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

// 生成 Release 说明：静态安装信息 + 基于 Conventional Commits 的自动更新日志
const repo = process.env.GITHUB_REPOSITORY || 'Leon-Ning-san/HomuraReader';
const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const tag = process.env.GITHUB_REF_NAME || `v${version}`;

const SECTIONS = [
  ['feat', '✨ 新功能'],
  ['fix', '🐛 问题修复'],
  ['perf', '⚡ 性能优化'],
  ['refactor', '♻️ 重构'],
  ['docs', '📚 文档'],
  ['build', '🔧 构建与 CI'],
  ['misc', '🧹 其他']
];

const SECTION_OF = {
  feat: 'feat',
  fix: 'fix',
  perf: 'perf',
  refactor: 'refactor',
  docs: 'docs',
  build: 'build',
  ci: 'build',
  chore: 'misc',
  style: 'misc',
  test: 'misc',
  revert: 'misc'
};

// GitHub 网页直接改 README 会生成英文提交信息；发布日志里统一折叠成中文。
const SUBJECT_ALIASES = new Map([
  ['Update README.md', 'docs(readme): 同步更新中文 README'],
  ['Update README.en.md', 'docs(readme): 同步更新英文 README'],
  ['Update README.ja.md', 'docs(readme): 同步更新日文 README'],
  ['Update README.es.md', 'docs(readme): 同步更新西班牙语 README'],
  ['Revise README for clarity and project details', 'docs(readme): 调整 README 结构与项目说明']
]);

const HIDDEN_SUBJECTS = new Set([
  'Add CodeQL analysis workflow configuration',
  'chore(ci): 移除 CodeQL 分析工作流'
]);

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

// 找到当前 tag 之前的最近一个 tag；首个版本没有上一版
let previousTag = null;
try {
  previousTag = git(['describe', '--tags', '--abbrev=0', `${tag}^`]);
} catch {
  previousTag = null;
}

let changelog = '首个版本，包含完整的本地阅读体验。';

if (previousTag) {
  const lines = git(['log', `${previousTag}..${tag}`, '--no-merges', '--pretty=format:%h%x09%s'])
    .split('\n')
    .filter(Boolean);

  const groups = new Map(SECTIONS.map(([key]) => [key, []]));
  const seen = new Set();

  for (const line of lines) {
    const tab = line.indexOf('\t');
    const hash = line.slice(0, tab);
    const rawSubject = line.slice(tab + 1);
    if (HIDDEN_SUBJECTS.has(rawSubject)) continue;
    const subject = SUBJECT_ALIASES.get(rawSubject) || rawSubject;
    // 发版提交本身不算更新内容
    if (/^chore\(release\)/i.test(subject)) continue;
    const match = subject.match(/^(\w+)(?:\(([^)]+)\))?!?:\s*(.+)$/);
    const section = SECTION_OF[match ? match[1].toLowerCase() : ''] || 'misc';
    const desc = match ? match[3] : subject;
    const entryKey = `${section}:${desc}`;
    if (seen.has(entryKey)) continue;
    seen.add(entryKey);
    groups.get(section).push(`- ${desc}（[${hash}](${server}/${repo}/commit/${hash})）`);
  }

  const blocks = SECTIONS.filter(([key]) => groups.get(key).length).map(
    ([key, label]) => `### ${label}\n\n${groups.get(key).join('\n')}`
  );

  changelog = blocks.join('\n\n') || '本次发布无用户可见变更。';
  changelog += `\n\n**完整对比**：[${previousTag}...${tag}](${server}/${repo}/compare/${previousTag}...${tag})`;
}

const body = `# HOMURA ${tag}

本地优先的 ACGN 漫画、轻小说与图集阅读器，支持 macOS、Windows、Linux 和 Android。
书籍解析、分页与渲染全部在本机完成，不上传书籍内容。

## 🔄 更新日志

${changelog}

## ✨ 功能亮点

- **格式齐全**：EPUB / KEPUB、CBZ / ZIP、PDF、MOBI、TXT、Markdown 与图片文件夹；桌面端支持目录导入
- **小说阅读**：自动分页、竖排文字，按书记忆字号、字体、行距和页边距
- **漫画阅读**：单页、双页、首页单排、日漫右→左与上下条漫滚动
- **翻页手感**：圆角覆盖滑动、跟手卷页、淡入与滚动模式可自由切换
- **10 套主题 × 3 种表面**：白昼 / 暖色护眼 / 夜间，适配桌面与手机界面
- **本地书架**：书库、收藏、自定义封面、阅读进度与排版记忆全部保存在本机
- **可选 WebDAV 同步**：默认关闭，仅同步进度、收藏、书库与内容指纹；原文件、正文、封面和本机路径不上传
- **运行日志**：设置内可查看最近日志并导出本地文件，方便定位解析、同步与原生桥问题
- **顺手操作**：滚轮与键盘翻页，Android 支持音量键翻页；大文件导入可取消并重试

## 📦 下载安装

| 平台 | 安装包 |
| --- | --- |
| macOS | \`.dmg\`（Universal，Apple Silicon + Intel） |
| Windows | NSIS \`-setup.exe\` |
| Linux | \`.deb\` / \`.rpm\` |
| Android | \`.apk\`（arm64-v8a / armeabi-v7a） |

> **自动更新**：macOS 与 Windows 已支持应用内自动下载并重启更新；原通过 \`.msi\` 安装的 Windows 用户建议卸载旧版并安装一次 NSIS 版以启用自动更新。
>
> **Android**：新设备优先选择 arm64-v8a；仅支持 32 位的旧设备请选择 armeabi-v7a。

## 🍎 macOS 首次打开

当前安装包使用免费 Ad-hoc 签名，尚未经过 Apple 开发者公证。若系统提示「已损坏，无法打开」或「无法验证开发者」：

1. 将 \`HOMURA.app\` 拖入「应用程序」文件夹后，在终端执行：
   \`\`\`bash
   xattr -cr /Applications/HOMURA.app
   \`\`\`
2. 或在「系统设置 → 隐私与安全性」底部点击 **仍要打开**。

## 🛠 从源码构建

\`\`\`bash
npm install
npm run build       # 桌面安装包
\`\`\`

Android 构建命令与 keystore 配置见 README 与 \`docs/features.md\`。桌面构建产物位于
\`src-tauri/target/release/bundle/\`。

## 📌 说明

- 书籍元数据、原始文件与阅读进度保存在本机；Tauri 版还会把元数据镜像到本地 SQLite。
- 卸载应用或清理应用数据会同时清除本地书架，请自行保留原始书籍与重要数据。
- 欢迎通过 [Issues](${server}/${repo}/issues) 反馈问题与建议。

## 💛 支持项目

<img src="${server}/${repo}/raw/main/.github/assets/sponsorship.jpg" width="360" alt="秋雨凛的赞赏码" />
`;

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `body<<__RELEASE_BODY_EOF__\n${body}\n__RELEASE_BODY_EOF__\n`);
}

console.log(body);
