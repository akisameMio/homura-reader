import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const tauriRoot = new URL('../src-tauri/', import.meta.url);
const read = path => readFileSync(new URL(path, tauriRoot), 'utf8');

test('本地主窗口允许已注册的原生命令，包括导入命令的 IPC 别名', () => {
  const capability = JSON.parse(read('capabilities/default.json'));
  assert.ok(capability.windows.includes('main'));
  assert.notEqual(capability.local, false);
  assert.equal(capability.remote, undefined);

  const handlers = read('src/lib.rs').match(/tauri::generate_handler!\[([\s\S]*?)\]/)?.[1];
  assert.ok(handlers, '找不到应用原生命令注册表');
  const registered = new Set();
  for (const path of handlers.split(',').map(path => path.trim()).filter(Boolean)) {
    const [module, handler] = path.includes('::') ? path.split('::') : ['lib', path];
    const declaration = read(`src/${module}.rs`).match(
      new RegExp(`#\\[tauri::command([^\\]]*)\\]\\s+(?:pub )?(?:async )?fn ${handler}\\(`)
    );
    assert.ok(declaration, `找不到原生命令 ${module}::${handler}`);
    registered.add(declaration[1].match(/\brename\s*=\s*"([^"]+)"/)?.[1] ?? handler);
  }
  assert.ok(registered.has('scanImportPaths'));
  assert.ok(registered.has('stageImportPath'));

  for (const command of [
    'onedrive_load_status',
    'onedrive_save_client_config',
    'onedrive_activate_builtin',
    'onedrive_start_oauth',
    'onedrive_wait_oauth',
    'onedrive_cancel_oauth',
    'onedrive_set_root_folder',
    'onedrive_disconnect',
    'onedrive_check_connection',
    'onedrive_list_folder',
    'onedrive_search_files',
    'onedrive_get_file_meta',
    'onedrive_read_range',
    'onedrive_sync_read',
    'onedrive_sync_write',
  ]) {
    assert.ok(registered.has(command), `缺少 OneDrive 原生命令 ${command}`);
  }
  assert.ok(capability.permissions.includes('allow-onedrive-commands'));

  const fsScope = capability.permissions.find(
    entry => typeof entry === 'object' && entry !== null && entry.identifier === 'fs:scope'
  );
  assert.ok(fsScope?.deny, '缺少 fs:scope deny 列表');
  for (const privatePath of [
    '$APPDATA/homura-onedrive-credentials.json',
    '$APPDATA/.homura-onedrive-credentials.json.tmp',
    '$APPDATA/homura-onedrive-avatar.json',
    '$APPDATA/.homura-onedrive-avatar.json.tmp',
  ]) {
    assert.ok(fsScope.deny.includes(privatePath), `fs:scope 未拒绝访问 ${privatePath}`);
  }

  const allowed = new Set();
  for (const file of readdirSync(new URL('permissions/', tauriRoot))) {
    if (!file.endsWith('.toml')) continue;
    for (const permission of read(`permissions/${file}`).split('[[permission]]').slice(1)) {
      const identifier = permission.match(/^identifier\s*=\s*"([^"]+)"/m)?.[1];
      if (!capability.permissions.includes(identifier)) continue;
      const commands = permission.match(/^commands\.allow\s*=\s*\[([^\]]*)\]/m)?.[1] ?? '';
      for (const [, command] of commands.matchAll(/"([^"]+)"/g)) allowed.add(command);
    }
  }
  assert.deepEqual(allowed, registered);
});
