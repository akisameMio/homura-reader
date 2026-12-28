#!/usr/bin/env node
/* ============================================================================
   HOMURA · Google Drive 服务账号一键初始化脚本
   ----------------------------------------------------------------------------
   通过本机 gcloud CLI 自动完成：
   1. 创建（或复用）Google Cloud 项目
   2. 启用 Google Drive API
   3. 创建 homura-reader 只读服务账号并生成密钥
   4. 将密钥保存为项目根目录的 .homura-gdrive.json（已 gitignore，权限 0o600）
   完成后只需在 Google Drive 将书库文件夹「共享（查看者）」给输出的服务账号邮箱，
   重新运行 npm run dev / npm run build / npm run android:build 即可一键连接。
   ========================================================================== */

import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

const OUTPUT_FILE = resolve('.homura-gdrive.json');
const SA_NAME = 'homura-reader';

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit'
  });
}

function fail(message, hint) {
  console.error(`\n[gdrive:setup] ${message}`);
  if (hint) console.error(hint);
  process.exit(1);
}

try {
  run('gcloud', ['--version'], { capture: true });
} catch {
  fail(
    '未检测到 gcloud CLI。',
    '请先安装 Google Cloud SDK（https://cloud.google.com/sdk/docs/install），'
      + '或在 HOMURA 设置页按 2 步直达链接手动下载服务账号 JSON。'
  );
}

let activeAccount = '';
try {
  activeAccount = run('gcloud', ['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'], { capture: true }).trim();
} catch {
  activeAccount = '';
}
if (!activeAccount) {
  fail('尚未登录 gcloud 账号。', '请先运行：gcloud auth login');
}

const argProject = process.argv[2]?.trim();
const projectId = argProject || `homura-drive-${randomBytes(3).toString('hex')}`;
const saEmail = `${SA_NAME}@${projectId}.iam.gserviceaccount.com`;

console.log(`[gdrive:setup] 当前账号：${activeAccount}`);
console.log(`[gdrive:setup] 目标项目：${projectId}`);

if (!argProject) {
  console.log('\n[1/4] 创建 Google Cloud 项目…');
  try {
    run('gcloud', ['projects', 'create', projectId, '--name=HOMURA Drive']);
  } catch {
    fail(
      `创建项目 ${projectId} 失败。`,
      '如已存在可用项目，可直接传参复用：npm run gdrive:setup -- <你的项目ID>'
    );
  }
} else {
  console.log('\n[1/4] 复用指定项目…');
}

console.log('\n[2/4] 启用 Google Drive API…');
try {
  run('gcloud', ['services', 'enable', 'drive.googleapis.com', `--project=${projectId}`]);
} catch {
  fail('启用 Google Drive API 失败，请确认账号有该项目权限。');
}

console.log('\n[3/4] 准备服务账号…');
try {
  run('gcloud', ['iam', 'service-accounts', 'describe', saEmail, `--project=${projectId}`], { capture: true });
  console.log(`[gdrive:setup] 复用已有服务账号：${saEmail}`);
} catch {
  run('gcloud', [
    'iam', 'service-accounts', 'create', SA_NAME,
    '--display-name=HOMURA Reader',
    `--project=${projectId}`
  ]);
}

console.log('\n[4/4] 生成密钥到 .homura-gdrive.json…');
if (existsSync(OUTPUT_FILE)) {
  fail(
    '项目根目录已存在 .homura-gdrive.json。',
    '为避免覆盖已有密钥，请先移走或删除现有文件后重试。'
  );
}

run('gcloud', [
  'iam', 'service-accounts', 'keys', 'create', OUTPUT_FILE,
  `--iam-account=${saEmail}`,
  `--project=${projectId}`
]);
try {
  chmodSync(OUTPUT_FILE, 0o600);
} catch {
  // Windows 等平台忽略 POSIX 权限设置
}

const saved = JSON.parse(readFileSync(OUTPUT_FILE, 'utf8'));
console.log('\n✅ 已生成 .homura-gdrive.json（已加入 .gitignore，不会提交到 Git）');
console.log(`\n服务账号邮箱：\n  ${saved.client_email}\n`);
console.log('接下来只需 2 步：');
console.log('  1. 打开 Google Drive，将你的书库文件夹右键「共享」→ 粘贴上方邮箱（权限选「查看者」）。');
console.log('  2. 重新运行 npm run dev 或打包（npm run build / npm run android:build），在设置里点「一键连接」即可！');
