import test from 'node:test';
import assert from 'node:assert/strict';
import {
  M3_SHAPE_LIST,
  M3_SHAPE_NAMES,
  M3_SHAPE_VIEWBOX,
  getM3ShapePath,
  isM3ShapeName
} from '../src/services/m3Shapes.ts';

test('M3 Expressive 形状库包含完整 35 个官方形状且元数据一致', () => {
  assert.equal(M3_SHAPE_NAMES.length, 35);
  assert.equal(M3_SHAPE_LIST.length, 35);
  assert.equal(M3_SHAPE_VIEWBOX, '0 0 100 100');
  assert.deepEqual(
    M3_SHAPE_LIST.map(item => item.name),
    [...M3_SHAPE_NAMES]
  );
  assert.equal(new Set(M3_SHAPE_NAMES).size, 35);
});

test('所有 35 个形状均生成合法、有限且闭合的 SVG 路径并命中缓存', () => {
  for (const name of M3_SHAPE_NAMES) {
    assert.equal(isM3ShapeName(name), true);
    const path = getM3ShapePath(name);
    assert.equal(typeof path, 'string');
    assert.ok(path.startsWith('M '), `${name} 应以 M 指令开头`);
    assert.ok(path.endsWith('Z'), `${name} 应以 Z 闭合`);
    assert.equal(/NaN|Infinity|undefined/i.test(path), false, `${name} 不应包含非法数值`);

    const numbers = path.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    assert.ok(numbers.length >= 6, `${name} 应包含足够坐标点`);
    for (const num of numbers) {
      assert.ok(Number.isFinite(num), `${name} 坐标应为有限数`);
      assert.ok(num >= -50 && num <= 150, `${name} 参数 ${num} 超出合理范围`);
    }

    // 再次调用应返回同一缓存结果
    assert.equal(getM3ShapePath(name), path);
  }
});

test('未知形状名安全回退到 sunny', () => {
  assert.equal(isM3ShapeName('non-existent'), false);
  // @ts-expect-error 测试运行时容错回退
  assert.equal(getM3ShapePath('non-existent'), getM3ShapePath('sunny'));
});
