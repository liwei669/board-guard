import test from 'node:test';
import assert from 'node:assert/strict';
import { parseResistorOhms } from '../src/families.mjs';
test('电阻兆欧与毫欧区分大小写，避免分压计算产生十亿倍错误', () => {
  assert.equal(parseResistorOhms('10MΩ'), 10e6);
  assert.equal(parseResistorOhms('10mΩ'), 0.01);
  assert.equal(parseResistorOhms('4.7K'), 4700);
  assert.equal(parseResistorOhms('0R'), 0);
});
