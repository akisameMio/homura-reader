/* ============================================================================
   HOMURA · 图标字体覆盖守卫
   ----------------------------------------------------------------------------
   MdIcon.vue 的 ICON_CODEPOINTS 登记了私用区码点，但字形必须真实存在于
   本地 woff2 子集里，否则界面会渲染成空白（cloud_sync 曾因此漏检）。
   本脚本解析 woff2 的 cmap 表，校验每个登记的码点都能映射到非 0 字形；
   由 SVG_ICONS 覆盖的同名图标不走字体，不参与校验。
   由 npm run build:vite 自动执行，也可单独运行 npm run check:icons。
   ========================================================================== */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const MD_ICON_PATH = path.join(ROOT, 'src/components/MdIcon.vue');
const FONT_PATH = path.join(ROOT, 'src/assets/fonts/homura-symbols-rounded.woff2');

// WOFF2 规范附录中的 63 个已知表标签，按索引顺序排列。
const KNOWN_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post',
  'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT',
  'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea',
  'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH',
  'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar',
  'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar',
  'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop',
  'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'
];

function readUIntBase128(buf, state) {
  let value = 0;
  for (let i = 0; i < 5; i += 1) {
    const byte = buf[state.offset];
    if (byte === undefined) throw new Error('UIntBase128 越界');
    if (i === 0 && byte === 0x80) throw new Error('UIntBase128 前导零');
    state.offset += 1;
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return value;
  }
  throw new Error('UIntBase128 超过 5 字节');
}

export function readWoff2Codepoints(buf) {
  if (buf.toString('latin1', 0, 4) !== 'wOF2') throw new Error('不是 WOFF2 文件');
  const numTables = buf.readUInt16BE(12);
  const totalCompressedSize = buf.readUInt32BE(20);

  const state = { offset: 48 };
  const tables = [];
  for (let i = 0; i < numTables; i += 1) {
    const flags = buf[state.offset];
    state.offset += 1;
    const tagIndex = flags & 0x3f;
    let tag;
    if (tagIndex === 63) {
      tag = buf.toString('latin1', state.offset, state.offset + 4);
      state.offset += 4;
    } else {
      tag = KNOWN_TAGS[tagIndex];
    }
    const transformVersion = flags >> 6;
    const origLength = readUIntBase128(buf, state);
    const transformed = (tag === 'glyf' || tag === 'loca')
      ? transformVersion === 0
      : tag === 'hmtx' && transformVersion === 1;
    const streamLength = transformed ? readUIntBase128(buf, state) : origLength;
    tables.push({ tag, streamLength });
  }

  const stream = brotliDecompressSync(
    buf.subarray(state.offset, state.offset + totalCompressedSize)
  );

  // 解压流按目录顺序连续存放各表，找到 cmap 的切片。
  let cursor = 0;
  let cmap = null;
  for (const table of tables) {
    if (table.tag === 'cmap') {
      cmap = stream.subarray(cursor, cursor + table.streamLength);
      break;
    }
    cursor += table.streamLength;
  }
  if (!cmap) throw new Error('字体缺少 cmap 表');

  const codepoints = new Set();
  const numSubtables = cmap.readUInt16BE(2);
  for (let i = 0; i < numSubtables; i += 1) {
    const subtableOffset = cmap.readUInt32BE(4 + i * 8 + 4);
    const format = cmap.readUInt16BE(subtableOffset);
    if (format === 12) {
      const numGroups = cmap.readUInt32BE(subtableOffset + 12);
      for (let g = 0; g < numGroups; g += 1) {
        const group = subtableOffset + 16 + g * 12;
        const start = cmap.readUInt32BE(group);
        const end = cmap.readUInt32BE(group + 4);
        const startGlyph = cmap.readUInt32BE(group + 8);
        for (let cp = start; cp <= end; cp += 1) {
          if (startGlyph + (cp - start) !== 0) codepoints.add(cp);
        }
      }
    } else if (format === 4) {
      const segCount = cmap.readUInt16BE(subtableOffset + 6) / 2;
      const endCodes = subtableOffset + 14;
      const startCodes = endCodes + segCount * 2 + 2;
      const idDeltas = startCodes + segCount * 2;
      const idRangeOffsets = idDeltas + segCount * 2;
      for (let s = 0; s < segCount; s += 1) {
        const end = cmap.readUInt16BE(endCodes + s * 2);
        const start = cmap.readUInt16BE(startCodes + s * 2);
        const delta = cmap.readInt16BE(idDeltas + s * 2);
        const rangeOffset = cmap.readUInt16BE(idRangeOffsets + s * 2);
        for (let cp = start; cp <= end && cp !== 0xffff; cp += 1) {
          let glyph;
          if (rangeOffset === 0) {
            glyph = (cp + delta) & 0xffff;
          } else {
            const glyphPos = idRangeOffsets + s * 2 + rangeOffset + (cp - start) * 2;
            const raw = cmap.readUInt16BE(glyphPos);
            glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
          }
          if (glyph !== 0) codepoints.add(cp);
        }
      }
    }
  }
  return codepoints;
}

export function parseIconRegistrations(source) {
  const codepointBlock = source.match(/const ICON_CODEPOINTS[^=]*=\s*\{([\s\S]*?)\};/);
  if (!codepointBlock) throw new Error('MdIcon.vue 中未找到 ICON_CODEPOINTS');
  const codepoints = new Map();
  for (const match of codepointBlock[1].matchAll(/(\w+)\s*:\s*(0x[0-9a-f]+)/gi)) {
    codepoints.set(match[1], Number.parseInt(match[2], 16));
  }

  const svgBlock = source.match(/const SVG_ICONS[^=]*=\s*\{([\s\S]*?)\n\};/);
  const svgNames = new Set();
  if (svgBlock) {
    // 顶层键以两空格缩进，内层的 outline/filled 不会命中。
    for (const match of svgBlock[1].matchAll(/^ {2}(\w+)\s*:/gm)) {
      svgNames.add(match[1]);
    }
  }
  return { codepoints, svgNames };
}

export async function checkIcons() {
  const [source, font] = await Promise.all([
    readFile(MD_ICON_PATH, 'utf8'),
    readFile(FONT_PATH)
  ]);
  const { codepoints, svgNames } = parseIconRegistrations(source);
  const available = readWoff2Codepoints(font);

  const issues = [];
  for (const [name, codepoint] of codepoints) {
    if (svgNames.has(name)) continue;
    if (!available.has(codepoint)) {
      issues.push({
        name,
        codepoint,
        message: `${name} (U+${codepoint.toString(16).toUpperCase().padStart(4, '0')}) 不在 homura-symbols-rounded.woff2 子集中`
      });
    }
  }
  return issues;
}

async function main() {
  const issues = await checkIcons();
  if (!issues.length) {
    console.log('[HOMURA] 图标字体覆盖检查通过');
    return;
  }

  console.error('\n[HOMURA] 图标字体覆盖检查未通过：');
  for (const issue of issues) {
    console.error(`  src/components/MdIcon.vue  ${issue.message}`);
  }
  console.error('\n请改用字体中已有的图标，或改用 SVG_ICONS 内联 SVG，或重建 woff2 子集。\n');
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  main().catch(err => {
    console.error('[HOMURA] 图标字体覆盖检查失败：', err);
    process.exitCode = 1;
  });
}
