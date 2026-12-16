import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) {
      return {
        url: 'data:text/javascript,' + encodeURIComponent('export default "fake-worker.mjs";'),
        shortCircuit: true
      };
    }
    return nextResolve(specifier, context);
  }
});

const {
  createRangeEpubArchive,
  openEpubPreviewArchive,
  parseRangeBook,
  readStoredBook,
  resolveStoredFile,
  verifyReplacementBookSource
} = await import('../src/services/bookSourceOpen.ts');
const { HomuraStore } = await import('../src/services/storage.ts');
const { resetNativeRuntimeState } = await import('../src/services/nativeRuntime.ts');

const originalWindow = globalThis.window;
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

afterEach(() => {
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else delete globalThis.navigator;
  resetNativeRuntimeState();
});

function buildStoredZip(items) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const item of items) {
    const nameBytes = Buffer.from(item.name, 'utf8');
    const payload = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data, 'utf8');
    const crc = crc32(payload) >>> 0;

    const lfh = Buffer.alloc(30 + nameBytes.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(payload.length, 22);
    lfh.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(lfh, 30);

    const cdh = Buffer.alloc(46 + nameBytes.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(payload.length, 24);
    cdh.writeUInt16LE(nameBytes.length, 28);
    cdh.writeUInt32LE(offset, 42);
    nameBytes.copy(cdh, 46);

    localChunks.push(lfh, payload);
    centralChunks.push(cdh);
    offset += lfh.length + payload.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(items.length, 8);
  eocd.writeUInt16LE(items.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

function installOpfsMock(filesByPath) {
  function makeDir(prefix) {
    return {
      async getDirectoryHandle(name) {
        return makeDir(prefix ? `${prefix}/${name}` : name);
      },
      async getFileHandle(name) {
        const key = `${prefix}/${name}`;
        if (!(key in filesByPath)) throw new Error(`OPFS 缺少文件：${key}`);
        return {
          async getFile() {
            return filesByPath[key];
          }
        };
      }
    };
  }
  const root = {
    async getDirectoryHandle(name) {
      assert.equal(name, 'homura-sources');
      return makeDir('');
    }
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)',
      storage: { getDirectory: async () => root }
    }
  });
}

function stubStore(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const original = HomuraStore[key];
    HomuraStore[key] = value;
    t.after(() => { HomuraStore[key] = original; });
  }
}

test('createRangeEpubArchive 支持大小写无关 lowerMap、zip.readTexts 批量读取与 32 MiB 上限', async () => {
  const readTextCalls = [];
  const entries = [
    {
      name: 'OEBPS/Content.OPF',
      dir: false,
      async async(type) {
        return type === 'text' ? '<package/>' : new Blob(['<package/>']);
      }
    },
    {
      name: 'OEBPS/Text/Ch1.xhtml',
      dir: false,
      async async(type) {
        return type === 'text' ? '<p>正文</p>' : new Blob(['<p>正文</p>']);
      }
    }
  ];
  const byName = new Map(entries.map(e => [e.name, e]));
  const zipWithBatch = {
    entries,
    file: path => byName.get(path) || null,
    async readTexts(paths, maxTotalBytes) {
      readTextCalls.push({ paths, maxTotalBytes });
      return paths.map(p => (p === 'OEBPS/Content.OPF' ? '<package/>' : p === 'OEBPS/Text/Ch1.xhtml' ? '<p>正文</p>' : null));
    }
  };

  const archive = createRangeEpubArchive(zipWithBatch);
  assert.equal(archive.hasPath('oebps/content.opf'), true);
  assert.equal(archive.resolvePath(['missing.opf', 'oebps/content.opf']), 'OEBPS/Content.OPF');
  assert.equal(await (await archive.readBlobByPath('oebps/text/ch1.xhtml')).text(), '<p>正文</p>');
  assert.equal(archive.makePageItem('oebps/text/ch1.xhtml', '').zipEntry?.name, 'OEBPS/Text/Ch1.xhtml');

  const texts = await archive.readTexts(['oebps/content.opf', 'OEBPS/Text/Ch1.xhtml']);
  assert.deepEqual(texts, ['<package/>', '<p>正文</p>']);
  assert.equal(readTextCalls.length, 1);
  assert.equal(readTextCalls[0].maxTotalBytes, 32 * 1024 * 1024);
  assert.deepEqual(readTextCalls[0].paths, ['OEBPS/Content.OPF', 'OEBPS/Text/Ch1.xhtml']);

  // 无 readTexts 方法的替身回退顺序读取，并强制 32 MiB 文本总上限
  const hugeText = 'a'.repeat(17 * 1024 * 1024);
  const zipFallback = {
    entries: [
      { name: 'a.xhtml', dir: false, async async() { return hugeText; } },
      { name: 'b.xhtml', dir: false, async async() { return hugeText; } }
    ],
    file(path) {
      return this.entries.find(e => e.name === path) || null;
    }
  };
  const fallbackArchive = createRangeEpubArchive(zipFallback);
  await assert.rejects(fallbackArchive.readTexts(['a.xhtml', 'b.xhtml']), /32 MiB/);
});

test('parseRangeBook 解析 CBZ 过滤系统垃圾与隐藏点文件并生成缩略图', async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const zipBytes = buildStoredZip([
    { name: '__MACOSX/._001.jpg', data: jpeg },
    { name: '.DS_Store', data: Buffer.from('junk') },
    { name: '._002.jpg', data: jpeg },
    { name: '.hidden/003.jpg', data: jpeg },
    { name: '010.jpg', data: jpeg },
    { name: '002.jpg', data: jpeg }
  ]);

  globalThis.window = {
    __TAURI__: {
      core: {
        invoke: async (cmd) => {
          if (cmd === 'create_cover_thumbnail') {
            return { changed: false, mime: 'image/jpeg', width: 100, height: 100 };
          }
          throw new Error(`unexpected cmd: ${cmd}`);
        }
      }
    }
  };

  const book = await parseRangeBook({
    size: zipBytes.length,
    async read(start, end) { return zipBytes.subarray(start, end); }
  }, 'comic.cbz', 'cbz_junk_test');

  assert.equal(book.format, 'cbz');
  assert.equal(book.coverIsThumb, true);
  assert.equal(book.pageCount, 2);
  assert.deepEqual(book.pageItems.map(item => item.zipEntry.name), ['002.jpg', '010.jpg']);
  if (book.cover?.startsWith('blob:')) URL.revokeObjectURL(book.cover);
});

test('resolveStoredFile 遵循 AppData → Handle → OPFS → Blob 顺序并在大小不一致时回退', async () => {
  const order = [];
  const handleFile = new File(['from-handle'], 'book.txt', { type: 'text/plain' });
  const opfsFile = new File(['from-opfs-1234'], 'book.txt', { type: 'text/plain' });
  const blobFile = new Blob(['from-blob'], { type: 'text/plain' });

  // 1. nativePath 返回大小不匹配时，优先回退到 handle（早于 OPFS 与 Blob）
  installOpfsMock({ 'b1/book.txt': opfsFile });
  globalThis.window = {
    __TAURI__: { core: { invoke: async () => [1, 2] } },
    __TAURI_INTERNALS__: {
      invoke: async (cmd) => {
        if (cmd === 'plugin:fs|read_file') {
          order.push('native');
          return [1, 2];
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      }
    }
  };

  const resFromHandle = await resolveStoredFile({
    kind: 'file',
    name: 'book.txt',
    size: handleFile.size,
    nativePath: 'homura-native-sources/b1/source/book.txt',
    handle: {
      async queryPermission() { order.push('handle-query'); return 'granted'; },
      async getFile() { order.push('handle-read'); return handleFile; }
    },
    opfsPath: 'b1/book.txt',
    blob: blobFile
  }, 'book.txt');

  assert.equal(await resFromHandle.file.text(), 'from-handle');
  assert.deepEqual(order, ['native', 'handle-query', 'handle-read']);
  assert.equal(resFromHandle.failures[0].kind, 'native');
  assert.match(resFromHandle.failures[0].error.message, /大小不一致/);

  // 2. handle 拒权且 OPFS 大小不匹配时，回退到 IDB Blob
  order.length = 0;
  const resFromBlob = await resolveStoredFile({
    kind: 'file',
    name: 'book.txt',
    size: blobFile.size,
    handle: {
      async queryPermission() { order.push('handle-query'); return 'prompt'; },
      async requestPermission() { order.push('handle-request'); return 'denied'; },
      async getFile() { throw new Error('不应读取未授权 handle'); }
    },
    opfsPath: 'b1/book.txt',
    blob: blobFile
  }, 'book.txt');

  assert.equal(await resFromBlob.file.text(), 'from-blob');
  assert.deepEqual(order, ['handle-query', 'handle-request']);
  assert.deepEqual(resFromBlob.failures.map(f => f.kind), ['handle', 'opfs']);
  assert.match(resFromBlob.failures[1].error.message, /大小不一致/);

  // 3. openEpubPreviewArchive 同样遵循 Handle → OPFS → Blob，且不弹 requestPermission
  const previewCalls = [];
  const epubZip = buildStoredZip([
    { name: 'META-INF/container.xml', data: '<container><rootfile full-path="content.opf"/></container>' },
    { name: 'content.opf', data: '<package><metadata><dc:title>Preview</dc:title></metadata></package>' }
  ]);
  const epubHandleFile = new File([epubZip], 'preview.epub');
  let requested = false;
  const { result, blocked } = await openEpubPreviewArchive('b-prev', {
    kind: 'file',
    name: 'preview.epub',
    handle: {
      async queryPermission() { previewCalls.push('handle-query'); return 'granted'; },
      async requestPermission() { requested = true; return 'granted'; },
      async getFile() { previewCalls.push('handle-read'); return epubHandleFile; }
    },
    opfsPath: 'b1/book.txt',
    blob: new Blob(['bad-blob'])
  }, async (archive) => {
    const [opf] = await archive.readTexts(['content.opf']);
    return opf;
  });

  assert.equal(blocked, false);
  assert.equal(requested, false);
  assert.match(result, /<dc:title>Preview<\/dc:title>/);
  assert.deepEqual(previewCalls, ['handle-query', 'handle-read']);
});

test('verifyReplacementBookSource 校验失败时抛错，并释放临时预览与范围会话', async () => {
  const nativeCalls = [];
  let rangeReadCount = 0;
  globalThis.window = {
    __TAURI__: {
      core: {
        invoke: async (cmd) => {
          nativeCalls.push(cmd);
          if (cmd === 'inspectNativeReference') {
            return { size: 64, modifiedMs: 1000, seekable: true };
          }
          if (cmd === 'readNativeReferenceRange') {
            rangeReadCount++;
            return Array.from(Buffer.alloc(64, 0));
          }
          if (cmd === 'openDocument') {
            throw new Error('NATIVE_INVALID_DATA: broken epub');
          }
          if (cmd === 'close' || cmd === 'clearBook') return null;
          throw new Error(`unexpected cmd: ${cmd}`);
        }
      }
    }
  };

  // 1. nativeReference + nativeArchive 失败时抛错并清理原生会话
  await assert.rejects(
    verifyReplacementBookSource({
      kind: 'file',
      name: 'broken.epub',
      size: 64,
      lastModified: 1000,
      nativePath: 'homura-reference:ref_1',
      nativeReference: 'ref_1'
    }),
    /broken epub/
  );
  assert.ok(nativeCalls.includes('close'));
  assert.ok(nativeCalls.includes('clearBook'));

  // 2. nativeReference + .mobi（解析返回 null）触发错误并记录引用读取
  await assert.rejects(
    verifyReplacementBookSource({
      kind: 'file',
      name: 'broken.mobi',
      size: 64,
      lastModified: 1000,
      nativePath: 'homura-reference:ref_2',
      nativeReference: 'ref_2'
    }),
    /选中的原文件无法打开/
  );
  assert.ok(rangeReadCount >= 1);

  // 成功校验带封面的 CBZ 后，临时封面 Blob URL 应已被 discardParsedBook 释放
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const validCbz = buildStoredZip([{ name: '001.jpg', data: jpeg }]);
  const revoked = [];
  const originalRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (url) => {
    revoked.push(url);
    return originalRevoke.call(URL, url);
  };
  try {
    await verifyReplacementBookSource({
      kind: 'file',
      name: 'ok.cbz',
      size: validCbz.length,
      blob: new Blob([validCbz])
    });
    assert.ok(revoked.length >= 1, 'verifyReplacementBookSource 应释放临时预览封面 URL');
  } finally {
    URL.revokeObjectURL = originalRevoke;
  }

  // 无任何可读文件时抛明确错误
  await assert.rejects(
    verifyReplacementBookSource({ kind: 'file', name: 'missing.txt' }),
    /不存在|重新导入/
  );
});

test('NATIVE_SECURITY_LIMIT 与 NATIVE_LIMIT_EXCEEDED 触发非回退边界，绝不降级到 JSZip/Blob', async (t) => {
  for (const nativeErr of [
    'NATIVE_SECURITY_LIMIT: 压缩包路径越界',
    'NATIVE_LIMIT_EXCEEDED: 压缩包条目数超出上限'
  ]) {
    let fallbackReadCalled = false;
    const epubSource = {
      kind: 'file',
      name: 'guarded.epub',
      size: 32,
      nativePath: 'homura-native-sources/guarded/source/guarded.epub',
      handle: {
        async queryPermission() { fallbackReadCalled = true; return 'granted'; },
        async getFile() { fallbackReadCalled = true; throw new Error('不应回退读取 handle'); }
      },
      blob: new Blob(['fallback-must-not-run'])
    };
    stubStore(t, { getSource: async () => epubSource });

    const invocations = [];
    globalThis.window = {
      __TAURI__: {
        core: {
          invoke: async (cmd) => {
            invocations.push(cmd);
            if (cmd.endsWith('openDocument')) throw nativeErr;
            if (cmd.endsWith('close') || cmd.endsWith('clearBook')) return null;
            throw new Error(`unexpected cmd: ${cmd}`);
          }
        }
      },
      __TAURI_INTERNALS__: {
        invoke: async (cmd) => {
          if (cmd === 'plugin:fs|read_file') {
            fallbackReadCalled = true;
            throw new Error('不应回退 read_file');
          }
          return null;
        }
      }
    };

    const opened = await readStoredBook({ id: 'guarded', title: 'Guarded', type: 'epub', format: 'epub' });
    assert.equal(opened, null);
    assert.equal(fallbackReadCalled, false);
    assert.ok(invocations.some(cmd => cmd.endsWith('openDocument')));

    const preview = await openEpubPreviewArchive('guarded', epubSource, async () => {
      throw new Error('不应进入读取回调');
    });
    assert.deepEqual(preview, { result: null, blocked: true });
    assert.equal(fallbackReadCalled, false);
  }
});
