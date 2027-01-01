import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  checkIcons,
  parseIconRegistrations,
  readWoff2Codepoints
} from '../scripts/check-icons.mjs';

const FONT_URL = new URL('../src/assets/fonts/homura-symbols-rounded.woff2', import.meta.url);

test('解析 ICON_CODEPOINTS 与 SVG_ICONS 注册表', () => {
  const source = `
const ICON_CODEPOINTS: Record<string, number> = {
  cloud: 0xf15c,
  sync: 0xe627
};

const SVG_ICONS: Readonly<Record<string, { outline: string[]; filled?: string[] }>> = {
  headphones: {
    outline: ['M0 0']
  },
  pause: {
    outline: ['M0 0'],
    filled: ['M0 0']
  }
};
`;
  const { codepoints, svgNames } = parseIconRegistrations(source);
  assert.deepEqual([...codepoints], [['cloud', 0xf15c], ['sync', 0xe627]]);
  assert.deepEqual([...svgNames].sort(), ['headphones', 'pause']);
});

test('woff2 cmap 能识别已收录与未收录码点', async () => {
  const codepoints = readWoff2Codepoints(await readFile(FONT_URL));
  assert.ok(codepoints.has(0xf15c), 'cloud 应在子集中');
  assert.ok(codepoints.has(0xe627), 'sync 应在子集中');
  assert.ok(!codepoints.has(0xeb5a), 'cloud_sync 不在子集中');
});

test('仓库现有图标注册全部被字体子集覆盖', async () => {
  assert.deepEqual(await checkIcons(), []);
});
