import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const parts = JSON.parse(readFileSync(new URL('../profiles/parts.json', import.meta.url), 'utf8')).parts;
test('C3 符号的 RXD0/TXD0 号名和两类能力一致', () => {
  const part = parts.find(p => p.manufacturerPart === 'ESP32-C3-MINI-1');
  for (const field of ['inputPins', 'outputPins']) { assert.equal(part[field]['30'], 'RXD0'); assert.equal(part[field]['31'], 'TXD0'); }
  assert.equal(part.supplyMin, 3); assert.equal(part.supplyMax, 3.6); assert.equal(part.inputHighMinSupplyRatio, 0.75);
});
test('WROVER 的仅输入 GPIO 不得提供输出能力证据', () => {
  const part = parts.find(p => p.deviceName === 'esp32-wrover-IE-N8R8');
  for (const number of ['3', '4', '5', '6']) { assert.ok(part.inputPins[number]); assert.equal(part.outputPins[number], undefined); }
  assert.equal(part.supplyMin, 3); assert.equal(part.supplyMax, 3.6);
});
