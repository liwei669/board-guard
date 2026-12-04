import test from 'node:test';
import assert from 'node:assert/strict';
import { auditNetlist } from '../src/audit.mjs';

// 这几组网表只用"器件名 + 引脚名"表达电路，不引入样例里的具体网络名；
// 目的是把方向脚规则钉在"同一条网络上有没有按 profile 建模的输出脚"这个证据上。
const RAILS = { VSS: 0, LOGIC_3V3: 3.3, AUX_5V: 5 };
const RULES = ['TRANSLATOR_DIRECTION_STRAPPED'];

const part = (designator, deviceName, pins, extra = {}) => ({
  props: { Designator: designator, DeviceName: deviceName, 'Manufacturer Part': extra.mpn || '', ...extra.props },
  pinInfoMap: Object.fromEntries(Object.entries(pins).map(([number, [name, net]]) => [number, { name, net }])),
});

function netlist(components) {
  return JSON.stringify({ version: '2.0.0', projectId: 'direction-strap-test', components });
}

// ESP32 输出 IO4 -> 电平转换器 A 侧；B 侧 -> 串联电阻 -> WS2812B 的 DI。
function translatorBoard(dirNet) {
  return netlist({
    c1: part('IC801', 'ESP32-C3-MINI-1', {
      3: ['3V3', 'LOGIC_3V3'], 11: ['GND', 'VSS'], 18: ['IO4', 'DATA_LOW'],
    }, { mpn: 'ESP32-C3-MINI-1' }),
    c2: part('IC810', 'SN74LVC1T45DBVR', {
      1: ['VCCA', 'LOGIC_3V3'], 2: ['GND', 'VSS'], 3: ['A', 'DATA_LOW'],
      4: ['B', 'DATA_HIGH'], 5: ['DIR', dirNet], 6: ['VCCB', 'AUX_5V'],
    }, { mpn: 'SN74LVC1T45DBVR' }),
    c3: part('R810', '', { 1: ['1', 'DATA_HIGH'], 2: ['2', 'LED_IN'] }, { props: { Value: '33R' } }),
    c4: part('D810', 'WS2812B-2020', {
      1: ['DO', ''], 2: ['GND', 'VSS'], 3: ['DI', 'LED_IN'], 4: ['VDD', 'AUX_5V'],
    }, { mpn: 'WS2812B-2020' }),
  });
}

const audit = (text, rules = RULES, rails = RAILS) => auditNetlist(text, { rails, rules });

test('direction strap tied low while the A side is driven by a modelled output is a finding', () => {
  const report = audit(translatorBoard('VSS'));
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings.length, 1);
  const finding = report.findings[0];
  assert.equal(finding.rule, 'TRANSLATOR_DIRECTION_STRAPPED');
  assert.equal(finding.component, 'IC810');
  assert.equal(finding.pin, '5');
  assert.equal(finding.pinName, 'DIR');
  assert.equal(finding.net, 'VSS');
  assert.equal(finding.direction.strap, 'low');
  assert.equal(finding.direction.selectedInputSide, 'B');
  assert.deepEqual(finding.direction.drivenSides, ['A']);
  assert.equal(finding.evidence.functionTable.page, 14);
  assert.equal(report.coverage.checkedDirectionStraps, 1);
  assert.equal(report.unverified.length, 0);
});

test('the same board with DIR tied high passes: direction matches the modelled driver', () => {
  const report = audit(translatorBoard('LOGIC_3V3'));
  assert.equal(report.status, 'SUPPORTED_RULE_PASSED');
  assert.equal(report.findings.length, 0);
  assert.equal(report.unverified.length, 0);
});

test('a strap with no modelled driver on either data side is reported unverified, not as a finding', () => {
  const text = netlist({
    c2: part('IC810', 'SN74LVC1T45DBVR', {
      1: ['VCCA', 'LOGIC_3V3'], 2: ['GND', 'VSS'], 3: ['A', 'DATA_LOW'],
      4: ['B', 'DATA_HIGH'], 5: ['DIR', 'VSS'], 6: ['VCCB', 'AUX_5V'],
    }, { mpn: 'SN74LVC1T45DBVR' }),
    c3: part('J1', '', { 1: ['1', 'DATA_LOW'] }),
    c4: part('J2', '', { 1: ['1', 'DATA_HIGH'] }),
  });
  const report = audit(text);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.equal(report.findings.length, 0);
  assert.deepEqual(report.unverified.map(item => item.code), ['UNVERIFIED_DIRECTION_PINS']);
});

test('a board without a profiled direction pin reports NO_SUPPORTED_DIRECTION_PINS', () => {
  const text = netlist({
    c1: part('IC801', 'ESP32-C3-MINI-1', { 3: ['3V3', 'LOGIC_3V3'], 11: ['GND', 'VSS'], 18: ['IO4', 'DATA_LOW'] }, { mpn: 'ESP32-C3-MINI-1' }),
  });
  const report = audit(text);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.equal(report.findings.length, 0);
  assert.ok(report.unverified.some(item => item.code === 'NO_SUPPORTED_DIRECTION_PINS'));
});

test('the rule stays opt-in: the default rule set does not add direction findings', () => {
  const report = auditNetlist(translatorBoard('VSS'), { rails: RAILS });
  assert.equal(report.findings.length, 0);
  assert.deepEqual(report.coverage.rules, ['PULLUP_OVERVOLTAGE']);
});