import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditNetlist } from '../src/audit.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const demo = read('../docs/demo/before.netlist.json');
const config = read('../configs/demo.config.json');

test('范围外未知总线参与者仍阻止上拉自动改接', () => {
  const input = structuredClone(demo);
  input.components.external = { props: { Designator: 'U99', 'Manufacturer Part': 'UNLISTED' },
    pinInfoMap: { 1: { name: 'SDA', net: 'I2C_SDA' } } };
  const result = auditNetlist(input, { ...config, reviewScope: { components: ['U1', 'R1'] } });
  assert.equal(result.proposals.length, 0);
  assert.ok(result.unverified.some(item => item.code === 'REPAIR_REQUIRES_REVIEW'));
  assert.ok(!result.unverified.some(item => item.component === 'U99' && item.code === 'UNKNOWN_PART'));
});

test('范围外 I2C 地址仍占用总线，修复目标只能在范围内', () => {
  const input = read('../samples/case-03/input.netlist.json');
  const cfg = read('../samples/case-03/config.json');
  const result = auditNetlist(input, { ...cfg, reviewScope: { components: ['U2'] } });
  assert.ok(result.findings.some(item => item.rule === 'I2C_ADDRESS_CONFLICT'));
  assert.ok(result.proposals.every(item => item.component === 'U2'));
});

test('没有可证明驱动的输入必须待确认，不能累计为已完成检查', () => {
  const input = { version: '2.0.0', components: { led: {
    props: { Designator: 'D1', 'Manufacturer Part': 'WS2812B-2020' },
    pinInfoMap: { 3: { name: 'DI', net: 'DATA' }, 4: { name: 'VDD', net: 'V5' } },
  } } };
  const result = auditNetlist(input, { rails: { V5: 5 }, rules: ['DRIVER_VIH_MIN'] });
  assert.equal(result.status, 'REVIEW_REQUIRED');
  assert.equal(result.coverage.checkedInputHighPins, 0);
  assert.ok(result.unverified.some(item => item.code === 'UNVERIFIED_INPUT_VOLTAGE' && item.component === 'D1'));
});
