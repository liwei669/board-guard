import test from 'node:test';
import assert from 'node:assert/strict';
import { auditNetlist } from '../src/audit.mjs';

// 这三条规则来自一块真实 86 器件板的交付版盲审：三处真实缺陷原本
// 「0 命中 / 1 待确认 / 2 无信号」。这里用只表达电气拓扑的最小网表把判定钉住，
// 不复用那块板的位号与网络名。
const RAILS = { VSS: 0, P3V3: 3.3, P5V_BUCK: 5, P5V_SYS: 5, USB5: 5 };

const part = (designator, deviceName, pins, extra = {}) => ({
  props: { Designator: designator, DeviceName: deviceName, 'Manufacturer Part': extra.mpn || '', ...extra.props },
  pinInfoMap: Object.fromEntries(Object.entries(pins).map(([number, [name, net]]) => [number, { name, net }])),
});

const netlist = components => JSON.stringify({ version: '2.0.0', projectId: 'power-reset-test', components });

const mcu = (extraPins = {}) => part('IC701', 'ESP32-C3-MINI-1', {
  3: ['3V3', 'P3V3'], 11: ['GND', 'VSS'], 8: ['EN', 'MCU_EN'], 23: ['IO9', 'BOOT'],
  ...extraPins,
}, { mpn: 'ESP32-C3-MINI-1' });

// 双电源电平转换器：VCCA 固定 3V3，VCCB 由参数决定，用来检验「某一侧在某个供电模式下无源」。
const translator = vccbNet => part('IC710', 'SN74LVC1T45DBVR', {
  1: ['VCCA', 'P3V3'], 2: ['GND', 'VSS'], 3: ['A', 'DATA_LOW'], 4: ['B', 'DATA_HIGH'],
  5: ['DIR', 'P3V3'], 6: ['VCCB', vccbNet],
}, { mpn: 'SN74LVC1T45DBVR' });

const resistor = (designator, from, to) => part(designator, '', { 1: ['1', from], 2: ['2', to] }, { props: { Value: '10k' } });
const capacitor = (designator, from, to) => part(designator, '', { 1: ['1', from], 2: ['2', to] }, { props: { Value: '1uF' } });

const MODES = {
  'nominal-12V': { activeRails: ['P5V_BUCK', 'P5V_SYS', 'P3V3'] },
  'usb-backup': { activeRails: ['USB5', 'P5V_SYS', 'P3V3'] },
};

const audit = (text, rules, extra = {}) => auditNetlist(text, { rails: RAILS, rules, ...extra });

test('supply pin on a rail that the declared power mode does not power is a finding', () => {
  const report = audit(netlist({ c1: mcu(), c2: translator('P5V_BUCK') }),
    ['POWER_RAIL_UNREACHABLE'], { powerModes: MODES });
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings.length, 1);
  const [finding] = report.findings;
  assert.equal(finding.rule, 'POWER_RAIL_UNREACHABLE');
  assert.equal(finding.component, 'IC710');
  assert.equal(finding.pin, '6');
  assert.equal(finding.pinName, 'VCCB');
  assert.equal(finding.net, 'P5V_BUCK');
  assert.equal(finding.mode, 'usb-backup');
  assert.equal(report.coverage.checkedSupplyPins, 2);
  assert.equal(report.unverified.length, 0);
});

test('the same board with VCCB on a rail powered in every declared mode passes', () => {
  const report = audit(netlist({ c1: mcu(), c2: translator('P5V_SYS') }),
    ['POWER_RAIL_UNREACHABLE'], { powerModes: MODES });
  assert.equal(report.status, 'SUPPORTED_RULE_PASSED');
  assert.equal(report.findings.length, 0);
  assert.equal(report.unverified.length, 0);
  assert.equal(report.coverage.checkedSupplyPins, 2);
});

test('without declared power modes the rule refuses to call any rail unpowered', () => {
  const report = audit(netlist({ c1: mcu(), c2: translator('P5V_BUCK') }), ['POWER_RAIL_UNREACHABLE']);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.equal(report.findings.length, 0);
  assert.deepEqual(report.unverified.map(entry => entry.code), ['NO_POWER_MODES']);
});

const enableBoard = capOtherNet => netlist({
  c1: mcu(), c2: resistor('R701', 'MCU_EN', 'P3V3'), c3: capacitor('C701', 'MCU_EN', capOtherNet),
});

test('an RC delay capacitor returning to a signal net is a finding', () => {
  const report = audit(enableBoard('BOOT'), ['ENABLE_DELAY_CAP_MISWIRED']);
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings.length, 1);
  const [finding] = report.findings;
  assert.equal(finding.rule, 'ENABLE_DELAY_CAP_MISWIRED');
  assert.equal(finding.component, 'IC701');
  assert.equal(finding.pin, '8');
  assert.equal(finding.pinName, 'EN');
  assert.equal(finding.capacitor, 'C701');
  assert.equal(finding.otherNet, 'BOOT');
  assert.equal(finding.method, 'cap-to-signal-net');
  assert.deepEqual(finding.coupledPins, ['IC701.IO9']);
  assert.equal(report.coverage.checkedDelayCaps, 1);
});

test('an RC delay capacitor returning to a supply rail is a finding', () => {
  const report = audit(enableBoard('P3V3'), ['ENABLE_DELAY_CAP_MISWIRED']);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].method, 'cap-to-supply-rail');
  assert.equal(report.findings[0].otherVoltage, 3.3);
});

test('an RC delay capacitor returning to the 0 V rail passes and is counted as evaluated', () => {
  const report = audit(enableBoard('VSS'), ['ENABLE_DELAY_CAP_MISWIRED']);
  assert.equal(report.status, 'SUPPORTED_RULE_PASSED');
  assert.equal(report.findings.length, 0);
  assert.equal(report.unverified.length, 0);
  assert.equal(report.coverage.checkedDelayCaps, 1);
});

const tmp102 = (designator, addressNet, alertNet) => part(designator, 'TMP102', {
  1: ['SCL', 'I2C_SCL'], 2: ['GND', 'VSS'], 3: ['ALERT', alertNet], 4: ['ADD0', addressNet],
  5: ['V+', 'P3V3'], 6: ['SDA', 'I2C_SDA'],
}, { mpn: 'TMP102' });

const busBoard = (firstAddressNet, secondAddressNet) => netlist({
  c1: mcu(),
  c2: tmp102('U701', firstAddressNet, 'TEMP_ALERT'),
  c3: tmp102('U702', secondAddressNet, ''),
  c4: resistor('R702', 'TEMP_ALERT', 'P3V3'),
  c5: resistor('R703', 'I2C_SDA', 'P3V3'),
  c6: resistor('R704', 'I2C_SCL', 'P3V3'),
});

test('an address pin on a signal net is resolved to both levels and the colliding level is a finding', () => {
  const report = audit(busBoard('VSS', 'TEMP_ALERT'), ['I2C_ADDRESS_CONFLICT']);
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings.length, 1);
  const [finding] = report.findings;
  assert.equal(finding.rule, 'I2C_ADDRESS_CONFLICT');
  assert.equal(finding.method, 'ambiguous-address-pin');
  assert.deepEqual(finding.components, ['U701', 'U702']);
  assert.equal(finding.address7Bit, '0x48');
  assert.deepEqual(finding.ambiguousComponents, ['U702']);
  assert.equal(report.unverified.length, 0);
});

test('an ambiguous address pin with no colliding level stays unresolved instead of being called a conflict', () => {
  const report = audit(busBoard('I2C_SDA', 'TEMP_ALERT'), ['I2C_ADDRESS_CONFLICT']);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.equal(report.findings.length, 0);
  assert.deepEqual(report.unverified.map(entry => entry.code), ['I2C_ADDRESS_UNRESOLVED']);
  assert.match(report.unverified[0].message, /0x48 or 0x49/);
});

test('the three new rules stay opt-in and do not change the default rule set', () => {
  const report = auditNetlist(netlist({ c1: mcu(), c2: translator('P5V_BUCK') }), { rails: RAILS });
  assert.deepEqual(report.coverage.rules, ['PULLUP_OVERVOLTAGE']);
  assert.deepEqual(report.findings, []);
});

test('two resolved targets on one bus get a bounded relocate-address-pin proposal', () => {
  const report = audit(busBoard('VSS', 'VSS'), ['I2C_ADDRESS_CONFLICT']);
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings.length, 1);
  assert.equal(report.proposals.length, 1);
  const [proposal] = report.proposals;
  assert.equal(proposal.kind, 'relocate-address-pin');
  assert.equal(proposal.component, 'U701');
  assert.equal(proposal.pin, '4');
  assert.equal(proposal.fromNet, 'VSS');
  assert.equal(proposal.toNet, 'P3V3');
  assert.equal(proposal.address7Bit, '0x48');
  assert.equal(proposal.toAddress, '0x49');
  assert.equal(proposal.busSda, 'I2C_SDA');
  assert.equal(proposal.busScl, 'I2C_SCL');
  assert.ok(proposal.expectedFingerprint);
  assert.match(proposal.reason, /U701/);
});

test('an ambiguous address-pin conflict never gets an automatic proposal', () => {
  const report = audit(busBoard('VSS', 'TEMP_ALERT'), ['I2C_ADDRESS_CONFLICT']);
  assert.equal(report.findings.length, 1);
  assert.deepEqual(report.proposals, []);
});