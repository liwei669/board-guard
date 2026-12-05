import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWireLine, compileChangeScript } from '../src/eda-write.mjs';
test('真实画布读回的独立线段串不被补成斜线，非法坐标在删除前拒绝', () => {
  assert.deepEqual(normalizeWireLine([280, 650, 330, 650, 280, 700, 280, 650]), [[280, 650, 330, 650], [280, 700, 280, 650]]);
  assert.deepEqual(normalizeWireLine([[0, 0, 10, 0, 10, 10]]), [[0, 0, 10, 0, 10, 10]]);
  assert.throws(() => normalizeWireLine([0, 0, 1, 1]), /拒绝/);
});

test('占位符、引号和替换特殊字符作为网名数据保留，不参与 EDA 代码展开', () => {
  const input = { designator: '__PIN__', pin: '__TARGET__', fromNet: '$&__EXPECT__', toNet: '__PARAMS__";globalThis.injected=true;//' };
  const code = compileChangeScript(input);
  const literal = code.match(/const \{ DESIG, PIN, TARGET, EXPECT \} = (.+);/)[1];
  assert.deepEqual(JSON.parse(literal), { DESIG: input.designator, PIN: input.pin, TARGET: input.toNet, EXPECT: input.fromNet });
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  assert.doesNotThrow(() => new AsyncFunction('eda', code));
});
