import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { auditNetlist, assertExpectedPinChange, normalizeNetlist, netlistFingerprint } from '../src/audit.mjs';
import { classifyComponent, parsePassiveValue } from '../src/families.mjs';
import { summarizeNetlist, pickPrimarySheet } from '../src/netlist-set.mjs';

const before = JSON.parse(readFileSync(new URL('../docs/demo/before.netlist.json', import.meta.url), 'utf8'));
const after = JSON.parse(readFileSync(new URL('../docs/demo/after.netlist.json', import.meta.url), 'utf8'));
const config = JSON.parse(readFileSync(new URL('../configs/demo.config.json', import.meta.url), 'utf8'));
const clone = value => structuredClone(value);

test('detects the actual EDA-exported 5 V pull-up and cites the manufacturer table', () => {
  const result = auditNetlist(before, config);
  assert.equal(result.status, 'ISSUES_FOUND');
  assert.equal(result.findings.length, 1);
  assert.deepEqual([result.findings[0].component, result.findings[0].pinName,
    result.findings[0].resistor, result.findings[0].pullupVoltage, result.findings[0].highInputLimit],
  ['U1', 'IO4', 'R1', 5, 3.6]);
  assert.equal(result.findings[0].evidence.voltageTable.table, '6-3');
  assert.equal(result.proposals[0].toNet, '3V3');
});

test('the independently re-exported repaired schematic passes only the supported rule', () => {
  const result = auditNetlist(after, config);
  assert.equal(result.status, 'SUPPORTED_RULE_PASSED');
  assert.equal(result.findings.length, 0);
  assert.equal(result.coverage.checkedPullups, 1);
  assert.match(result.limitation, /whole-board/);
});

test('missing voltage information requires review and is never guessed from 5V in the net name', () => {
  const incomplete = clone(config); delete incomplete.rails['5V'];
  const result = auditNetlist(before, incomplete);
  assert.equal(result.status, 'REVIEW_REQUIRED');
  assert.equal(result.proposals.length, 0);
  assert.ok(result.unverified.some(u => u.code === 'UNVERIFIED_RESISTOR_BRANCH'));
});

test('detection survives arbitrary net and designator renaming', () => {
  const renamed = clone(before);
  const mapping = { '5V': 'EXT_RAIL', '3V3': 'CORE_RAIL', 'I2C_SDA': 'BUS_ALPHA' };
  for (const component of Object.values(renamed.components)) {
    component.props.Designator = component.props.Designator === 'U1' ? 'IC97' : 'RP22';
    for (const pin of Object.values(component.pinInfoMap)) pin.net = mapping[pin.net] || pin.net;
  }
  const result = auditNetlist(renamed, { rails: { EXT_RAIL: 5, CORE_RAIL: 3.3, GND: 0 } });
  assert.equal(result.findings[0].component, 'IC97');
  assert.equal(result.findings[0].resistor, 'RP22');
  assert.equal(result.proposals[0].toNet, 'CORE_RAIL');
});

test('resistor pin orientation does not determine which terminal is the supply side', () => {
  const reversed = clone(before);
  [reversed.components.gge2.pinInfoMap['1'].net, reversed.components.gge2.pinInfoMap['2'].net]
    = [reversed.components.gge2.pinInfoMap['2'].net, reversed.components.gge2.pinInfoMap['1'].net];
  assert.equal(auditNetlist(reversed, config).proposals[0].pin, '2');
});

test('unknown bus participants prevent a repair proposal', () => {
  const unknown = clone(before);
  unknown.components.external = { props: { Designator: 'U2', 'Manufacturer Part': 'UNKNOWN-SENSOR' },
    pinInfoMap: { '1': { number: '1', name: 'SDA', net: 'I2C_SDA' } } };
  const result = auditNetlist(unknown, config);
  assert.equal(result.findings.length, 1);
  assert.equal(result.proposals.length, 0);
  assert.ok(result.unverified.some(u => u.code === 'UNKNOWN_PART'));
});

test('an unknown MCU cannot receive an invented electrical limit', () => {
  const unknown = clone(before); unknown.components.gge1.props['Manufacturer Part'] = 'UNKNOWN-MCU';
  const result = auditNetlist(unknown, config);
  assert.equal(result.status, 'REVIEW_REQUIRED');
  assert.equal(result.findings.length, 0);
  assert.equal(result.proposals.length, 0);
});

test('a pin-name mismatch with the curated module profile requires review', () => {
  const mismatch = clone(before); mismatch.components.gge1.pinInfoMap['18'].name = 'POWER_OUT';
  const result = auditNetlist(mismatch, config);
  assert.equal(result.status, 'REVIEW_REQUIRED');
  assert.ok(result.unverified.some(u => u.code === 'PIN_PROFILE_MISMATCH'));
});

test('an unconnected or unverified supply prevents a voltage calculation', () => {
  const missing = clone(before); missing.components.gge1.pinInfoMap['3'].net = '';
  assert.ok(auditNetlist(missing, config).unverified.some(u => u.code === 'UNVERIFIED_SUPPLY'));
});

test('no supported pull-up paths means review required', () => {
  const unsupported = clone(before); delete unsupported.components.gge2;
  assert.equal(auditNetlist(unsupported, config).status, 'REVIEW_REQUIRED');
});

test('a pinless logo component is carried but never given electrical data', () => {
  const pinless = clone(before);
  pinless.components.logo = {
    props: { Designator: 'LOGO1', DeviceName: '嘉立创二维码5x5' },
    altLibs: { devices: [], footprints: [] },
    pinInfoMap: {},
  };
  const logo = normalizeNetlist(pinless).components.find(component => component.designator === 'LOGO1');
  assert.deepEqual(logo.pins, []);
  const result = auditNetlist(pinless, config);
  assert.deepEqual(result.coverage.componentsWithoutPins, ['LOGO1']);
  assert.ok(result.unverified.some(entry => entry.code === 'UNKNOWN_PART'));
  assert.equal(result.findings.length, auditNetlist(before, config).findings.length,
    'a pinless graphic component must not add or remove electrical findings');
});

test('malformed and ambiguous inputs are rejected rather than silently producing an empty result', () => {
  assert.throws(() => normalizeNetlist({ version: '2.0.0', components: {} }), /nonempty/);
  const malformed = clone(before); delete malformed.components.gge2.pinInfoMap;
  assert.throws(() => normalizeNetlist(malformed), /pinInfoMap/);
  const duplicate = clone(before); duplicate.components.gge2.props.Designator = 'U1';
  assert.throws(() => normalizeNetlist(duplicate), /duplicate/);
  assert.throws(() => auditNetlist(before, { rails: { '3V3': NaN } }), /Invalid/);
});

test('real before/after exports differ at exactly the intended resistor terminal', () => {
  const proposal = auditNetlist(before, config).proposals[0];
  assert.deepEqual(assertExpectedPinChange(before, after, proposal),
    { changedPins: 1, unrelatedComponentPropertiesAndConnectionsUnchanged: true });
});

test('a stale proposal is rejected', () => {
  const proposal = auditNetlist(before, config).proposals[0];
  assert.throws(() => assertExpectedPinChange(after, after, proposal), /Stale/);
});

test('an unintended change to another pin is detected', () => {
  const unexpected = clone(after); unexpected.components.gge1.pinInfoMap['1'].net = '3V3';
  assert.throws(() => assertExpectedPinChange(before, unexpected, auditNetlist(before, config).proposals[0]), /beyond/);
});

test('unexpected part-property changes are also detected', () => {
  const unexpected = clone(after); unexpected.components.gge2.props.Value = '10k';
  assert.throws(() => assertExpectedPinChange(before, unexpected, auditNetlist(before, config).proposals[0]), /beyond/);
});

test('semantic fingerprints are stable when object key order changes', () => {
  const shuffled = clone(before);
  shuffled.components = Object.fromEntries(Object.entries(shuffled.components).reverse());
  assert.equal(netlistFingerprint(shuffled), netlistFingerprint(before));
});

test('the command exits with a finding status for the bad export and zero for the repaired export', () => {
  const cwd = new URL('..', import.meta.url);
  const bad = spawnSync(process.execPath, ['scripts/audit.mjs', 'docs/demo/before.netlist.json'], { cwd, encoding: 'utf8' });
  const good = spawnSync(process.execPath, ['scripts/audit.mjs', 'docs/demo/after.netlist.json'], { cwd, encoding: 'utf8' });
  assert.equal(bad.status, 2, bad.stderr);
  assert.equal(good.status, 0, good.stderr);
});

const case02 = JSON.parse(readFileSync(new URL('../samples/case-02/input.netlist.json', import.meta.url), 'utf8'));
const case02Config = JSON.parse(readFileSync(new URL('../samples/case-02/config.json', import.meta.url), 'utf8'));
const case03 = JSON.parse(readFileSync(new URL('../samples/case-03/input.netlist.json', import.meta.url), 'utf8'));
const case03Config = JSON.parse(readFileSync(new URL('../samples/case-03/config.json', import.meta.url), 'utf8'));

test('an empty EN pin is reported only under the declared rule and cites the datasheet warning', () => {
  const report = auditNetlist(case02, case02Config);
  const finding = report.findings.find(f => f.rule === 'ENABLE_FLOATING');
  assert.ok(finding);
  assert.deepEqual([finding.component, finding.pin, finding.pinName], ['U1', '8', 'EN']);
  assert.match(finding.evidence.quote, /Do not leave the EN pin floating/);
  const withoutRule = auditNetlist(case02, { rails: case02Config.rails });
  assert.ok(!withoutRule.findings.some(f => f.rule === 'ENABLE_FLOATING'));
  const driven = clone(case02); driven.components.gge1.pinInfoMap['8'].net = '3V3';
  assert.ok(!auditNetlist(driven, case02Config).findings.some(f => f.rule === 'ENABLE_FLOATING'));
});

test('two TMP102 on one bus conflict at 0x48, and moving one ADD0 to V+ resolves it', () => {
  const report = auditNetlist(case03, case03Config);
  const finding = report.findings.find(f => f.rule === 'I2C_ADDRESS_CONFLICT');
  assert.ok(finding);
  assert.deepEqual(finding.components, ['U2', 'U3']);
  assert.equal(finding.address7Bit, '0x48');
  assert.equal(finding.sdaNet, 'I2C_SDA');
  assert.equal(finding.sclNet, 'I2C_SCL');
  const shifted = clone(case03); shifted.components.sensorB.pinInfoMap['4'].net = '3V3';
  assert.equal(auditNetlist(shifted, case03Config).findings.length, 0);
});

test('an address pin on an undeclared net requires review instead of an invented address', () => {
  const odd = clone(case03); odd.components.sensorB.pinInfoMap['4'].net = 'ADDR_MID';
  const report = auditNetlist(odd, case03Config);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.ok(report.unverified.some(u => u.code === 'I2C_ADDRESS_UNRESOLVED'));
});

test('an unknown rule name is rejected rather than silently ignored', () => {
  assert.throws(() => auditNetlist(case03, { rails: { GND: 0 }, rules: ['MAGIC'] }), /Unsupported rule/);
});

const withUnlistedPart = () => {
  const mixed = clone(before);
  mixed.components.ext = { props: { Designator: 'U9', 'Manufacturer Part': 'UNLISTED-SENSOR' },
    pinInfoMap: { '1': { number: '1', name: 'OUT', net: 'I2C_SDA' } } };
  return mixed;
};

test('reviewScope judges only declared parts and reports the rest as skipped, not unknown', () => {
  const report = auditNetlist(withUnlistedPart(), { ...config, reviewScope: { components: ['U1', 'R1'] } });
  assert.equal(report.findings.length, 1);
  assert.ok(!report.unverified.some(u => u.code === 'UNKNOWN_PART'));
  assert.deepEqual([report.coverage.components, report.coverage.reviewedComponents,
    report.coverage.skippedComponents], [3, 2, 1]);
  assert.deepEqual(report.coverage.reviewScope, ['R1', 'U1']);
  assert.match(report.limitation, /other 1 were not examined/);
});

test('a part declared in scope still needs a profile', () => {
  const report = auditNetlist(withUnlistedPart(), { ...config, reviewScope: { components: ['U1', 'R1', 'U9'] } });
  assert.ok(report.unverified.some(u => u.code === 'UNKNOWN_PART' && u.component === 'U9'));
  assert.equal(report.coverage.skippedComponents, 0);
});

test('范围内目标仍受范围外同总线地址约束', () => {
  const report = auditNetlist(case03, { ...case03Config, reviewScope: { components: ['U2'] } });
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].rule, 'I2C_ADDRESS_CONFLICT');
  assert.equal(report.coverage.checkedI2cTargets, 1);
  assert.equal(report.coverage.reviewedComponents, 1);
});

test('a malformed or unverifiable reviewScope is rejected instead of silently auditing nothing', () => {
  assert.throws(() => auditNetlist(before, { ...config, reviewScope: [] }), /must be an object/);
  assert.throws(() => auditNetlist(before, { ...config, reviewScope: { components: [] } }), /nonempty array/);
  assert.throws(() => auditNetlist(before, { ...config, reviewScope: { components: ['U1', 'U1'] } }), /Duplicate/);
  assert.throws(() => auditNetlist(before, { ...config, reviewScope: { components: ['U404'] } }), /not present/);
});

const case04 = JSON.parse(readFileSync(new URL('../samples/case-04/input.netlist.json', import.meta.url), 'utf8'));
const case04Config = JSON.parse(readFileSync(new URL('../samples/case-04/config.json', import.meta.url), 'utf8'));
const part = (designator, value, pins, name) => ({ designator,
  props: { Designator: designator, Value: value, Name: name || value },
  pins: pins.map((pinName, index) => ({ number: String(index + 1), name: pinName, net: '' })) });

test('library value strings are parsed into electrical quantities', () => {
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) <= Math.abs(expected) * 1e-12 + 1e-18,
    `${actual} != ${expected}`);
  assert.equal(parsePassiveValue('4.7k').ohms, 4700);
  assert.equal(parsePassiveValue('10R').ohms, 10);
  assert.equal(parsePassiveValue('2.2k').ohms, 2200);
  close(parsePassiveValue('100nF').farads, 1e-7);
  close(parsePassiveValue('470uF / 10V').farads, 470e-6);
  close(parsePassiveValue('1uF film').farads, 1e-6);
  assert.equal(parsePassiveValue('PTC 1.5A hold'), null);
  assert.equal(parsePassiveValue('2N3904 / E B C'), null);
});

test('families are recognised from value, name, pin names and designator', () => {
  assert.equal(classifyComponent(part('R7', '10k', ['1', '2'])).family, 'resistor');
  assert.equal(classifyComponent(part('C9', '10uF / 16V', ['1', '2'])).family, 'capacitor');
  assert.equal(classifyComponent(part('D1', 'RED LED / A K', ['A', 'K'])).family, 'led');
  assert.equal(classifyComponent(part('Q1', '2N3904 / E B C', ['E', 'B', 'C'])).family, 'transistor');
  assert.equal(classifyComponent(part('J5', 'RF SIGNAL / DRA818U', ['1', '2', '3', '4', '5', '6', '7', '8'])).family, 'connector');
  assert.equal(classifyComponent(part('U2', 'LM386N-1 / DIP8', ['1', '2', '3', '4', '5', '6', '7', '8'])).family, 'ic');
  assert.equal(classifyComponent(part('X1', '???', ['1', '2'])).family, 'unknown');
});

test('the real-board divider passes when the shunt is the original 20k', () => {
  const clean = clone(case04);
  clean.components.ic_R8.props.Value = '20k';
  const report = auditNetlist(clean, case04Config);
  assert.equal(report.findings.length, 0);
  assert.equal(report.coverage.checkedInterfacePins, 1);
  assert.equal(report.coverage.interfaceChecks[0].voltage, 3.333333333);
  assert.equal(report.coverage.interfaceChecks[0].margin, 0.766666667);
  assert.equal(report.coverage.interfaceChecks[0].verdict, 'WITHIN');
});

test('a direct 5 V connection to a 3.8 V module input is caught with the datasheet limit', () => {
  const direct = clone(case04);
  delete direct.components.ic_R7;
  delete direct.components.ic_R8;
  direct.components.ic_U1.pinInfoMap['8'].net = 'PD_RF';
  const report = auditNetlist(direct, case04Config);
  const finding = report.findings.find(item => item.rule === 'DRIVER_ABS_MAX');
  assert.ok(finding);
  assert.equal(finding.voltage, 5);
  assert.equal(finding.limit, 4.1);
  assert.equal(finding.method, 'direct');
  assert.equal(finding.evidence.absMaxTable.table, '4');
  assert.match(finding.evidence.absMaxTable.quote, /VCC\+0\.3/);
});

test('a board without any curated profile cannot pass on family names alone', () => {
  const bare = clone(case04);
  bare.components.ic_U1.props.DeviceName = 'SOME-BOARD';
  bare.components.ic_J5.props.DeviceName = 'SOME-HEADER';
  const report = auditNetlist(bare, case04Config);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.ok(report.unverified.some(item => item.code === 'NO_MODELLED_COMPONENTS'));
  assert.ok(report.coverage.familyOnlyComponents.length >= 2);
});

test('a netlist sheet summary counts components and distinct pin nets', () => {
  const sheet = {
    components: {
      a: { pinInfoMap: { 1: { net: 'VCC' }, 2: { net: 'GND' }, 3: { net: '' } } },
      b: { pinInfoMap: { 1: { net: 'VCC' }, 2: { net: 'SIG' } } },
    },
  };
  const summary = summarizeNetlist(JSON.stringify(sheet));
  assert.equal(summary.components, 2);
  assert.equal(summary.nets, 3);
  assert.equal(summary.error, null);
  assert.equal(summarizeNetlist('').error, '网表为空');
  assert.match(summarizeNetlist('{').error, /网表无法解析/);
});

test('the schematic with the most components is audited, empty ones never win', () => {
  const sheets = [
    { schematic: 'empty', components: 0, error: null },
    { schematic: 'small', components: 2, error: null },
    { schematic: 'large', components: 46, error: null },
    { schematic: 'broken', components: 0, error: '网表为空' },
  ];
  assert.equal(pickPrimarySheet(sheets).schematic, 'large');
  assert.equal(pickPrimarySheet(sheets.filter(item => item.components === 0)), null);
  assert.equal(pickPrimarySheet([]), null);
});

test('enabling the pull-up rule on a profile without input pins reports unsupported instead of crashing', () => {
  const report = auditNetlist(case04, { ...case04Config, rules: ['PULLUP_OVERVOLTAGE'] });
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.ok(report.unverified.some(item => item.code === 'NO_SUPPORTED_PULLUPS'));
  assert.equal(report.coverage.checkedPullups, 0);
});

test('vendor library values with ohm signs and inductors are parsed', () => {
  assert.equal(parsePassiveValue('10kΩ').ohms, 10000);
  assert.equal(parsePassiveValue('100kΩ').ohms, 100000);
  assert.equal(parsePassiveValue('4.7uH').family, 'inductor');
  assert.ok(Math.abs(parsePassiveValue('4.7uH').henries - 4.7e-6) < 1e-12);
});

test('footprint and designator hints classify parts that carry only a vendor part number', () => {
  const part = (designator, footprint, pins) => ({
    props: { Designator: designator, FootprintName: footprint },
    pins: Array.from({ length: pins }, (_, index) => ({ number: String(index + 1), name: String(index + 1), net: '' })),
  });
  assert.equal(classifyComponent(part('D5', 'LED0603-RD', 2)).family, 'led');
  assert.equal(classifyComponent(part('TP1', 'TEST-SMD_L2.7-W1.0', 1)).family, 'testpoint');
  assert.equal(classifyComponent(part('U7', 'SOT-23-6_L2.9-W1.6-P0.95', 6)).family, 'ic');
  assert.equal(classifyComponent(part('U9', '', 1)).family, 'unknown');
});

test('a full orderable TMP102 part number resolves through the alias list', () => {
  const alias = clone(case03);
  for (const component of Object.values(alias.components)) component.props['Manufacturer Part'] = 'TMP102AIDRLR';
  const report = auditNetlist(alias, case03Config);
  assert.ok(report.findings.some(item => item.rule === 'I2C_ADDRESS_CONFLICT'));
});

const enetComponent = (designator, mpn, pins, extra = {}) => ({
  props: { Designator: designator, 'Manufacturer Part': mpn, DeviceName: mpn, Value: extra.Value || mpn, ...extra },
  pinInfoMap: Object.fromEntries(pins.map(([number, name, net]) => [number, { number, name, net }])),
});
const enetBoard = list => ({ version: '2.0.0', projectId: 'test-board',
  components: Object.fromEntries(list.map((component, index) => [`g${index}`, component])) });
const esp32Part = () => enetComponent('U1', 'ESP32-C3-MINI-1', [
  ['1', 'GND', 'GND'], ['3', '3V3', 'P3V3'], ['8', 'EN', 'MCU_EN'], ['18', 'IO4', 'LED_DATA'],
]);

test('a 3.3 V GPIO driving a 5 V WS2812B data input is below VIH', () => {
  const led = enetComponent('D10', 'WS2812B-2020', [['3', 'DI', 'LED_DATA'], ['4', 'VDD', 'P5V']]);
  const report = auditNetlist(enetBoard([esp32Part(), led]), {
    rails: { GND: 0, P3V3: 3.3, P5V: 5 }, rules: ['DRIVER_VIH_MIN'] });
  const finding = report.findings.find(item => item.rule === 'DRIVER_VIH_MIN');
  assert.ok(finding);
  assert.equal(finding.component, 'D10');
  assert.equal(finding.voltage, 3.3);
  assert.equal(finding.limit, 3.5);
  assert.equal(finding.method, 'direct');
  assert.match(finding.message, /3\.5 V/);
});

test('the same LED passes when a 5 V level translator drives it through a series resistor', () => {
  const translator = enetComponent('U7', 'SN74LVC1T45DBVR', [
    ['1', 'VCCA', 'P3V3'], ['3', 'A', 'LED_DATA'], ['4', 'B', 'LED_5V'], ['6', 'VCCB', 'P5V']]);
  const series = enetComponent('R20', '0603WAF330JT5E', [['1', '1', 'LED_5V'], ['2', '2', 'LED_DI']], { Value: '33Ω' });
  const led = enetComponent('D10', 'WS2812B-2020', [['3', 'DI', 'LED_DI'], ['4', 'VDD', 'P5V']]);
  const report = auditNetlist(enetBoard([esp32Part(), translator, series, led]), {
    rails: { GND: 0, P3V3: 3.3, P5V: 5 }, rules: ['DRIVER_VIH_MIN'] });
  assert.equal(report.findings.length, 0);
  const check = report.coverage.interfaceChecks.find(item => item.component === 'D10');
  assert.equal(check.method, 'series-resistor');
  assert.equal(check.voltage, 5);
  assert.equal(check.verdict, 'WITHIN');
});

test('an enable pin pulled to ground with no release path is reported', () => {
  const pullDown = enetComponent('R1', '0603WAF1002T5E', [['1', '1', 'MCU_EN'], ['2', '2', 'GND']], { Value: '10kΩ' });
  const report = auditNetlist(enetBoard([esp32Part(), pullDown]), {
    rails: { GND: 0, P3V3: 3.3, P5V: 5 }, rules: ['ENABLE_HELD_LOW'] });
  const finding = report.findings.find(item => item.rule === 'ENABLE_HELD_LOW');
  assert.ok(finding);
  assert.equal(finding.component, 'U1');
  assert.equal(finding.pinName, 'EN');
  assert.equal(finding.method, 'pull-down-only');
  assert.equal(finding.resistor, 'R1');
});

test('an enable pin with a pull-up is not flagged as held low', () => {
  const pullUp = enetComponent('R1', '0603WAF1002T5E', [['1', '1', 'P3V3'], ['2', '2', 'MCU_EN']], { Value: '10kΩ' });
  const report = auditNetlist(enetBoard([esp32Part(), pullUp]), {
    rails: { GND: 0, P3V3: 3.3, P5V: 5 }, rules: ['ENABLE_HELD_LOW'] });
  assert.equal(report.findings.length, 0);
  assert.equal(report.coverage.checkedEnablePins, 1);
});

test('an I2C bus without any pull-up resistor is reported on both lines', () => {
  const sensor = enetComponent('U5', 'TMP102AIDRLR', [
    ['1', 'SCL', 'I2C_SCL'], ['2', 'GND', 'GND'], ['3', 'ALERT', 'TEMP_ALERT'],
    ['4', 'ADD0', 'GND'], ['5', 'V+', 'P3V3'], ['6', 'SDA', 'I2C_SDA']]);
  const mcu = enetComponent('U1', 'ESP32-C3-MINI-1', [
    ['3', '3V3', 'P3V3'], ['8', 'EN', 'MCU_EN'], ['12', 'IO0', 'I2C_SDA'], ['13', 'IO1', 'I2C_SCL']]);
  const report = auditNetlist(enetBoard([mcu, sensor]), {
    rails: { GND: 0, P3V3: 3.3 }, rules: ['I2C_PULLUP_MISSING'] });
  assert.deepEqual(report.findings.map(item => item.net).sort(), ['I2C_SCL', 'I2C_SDA']);
  assert.ok(report.findings.every(item => item.rule === 'I2C_PULLUP_MISSING'));
  assert.equal(report.coverage.checkedI2cBusLines, 2);
});

test('an I2C bus with two pull-ups to 3.3 V passes the missing-pull-up rule', () => {
  const sensor = enetComponent('U5', 'TMP102AIDRLR', [
    ['1', 'SCL', 'I2C_SCL'], ['2', 'GND', 'GND'], ['3', 'ALERT', 'TEMP_ALERT'],
    ['4', 'ADD0', 'GND'], ['5', 'V+', 'P3V3'], ['6', 'SDA', 'I2C_SDA']]);
  const mcu = enetComponent('U1', 'ESP32-C3-MINI-1', [
    ['3', '3V3', 'P3V3'], ['8', 'EN', 'MCU_EN'], ['12', 'IO0', 'I2C_SDA'], ['13', 'IO1', 'I2C_SCL']]);
  const sda = enetComponent('R16', '0603WAF4701T5E', [['1', '1', 'P3V3'], ['2', '2', 'I2C_SDA']], { Value: '4.7kΩ' });
  const scl = enetComponent('R17', '0603WAF4701T5E', [['1', '1', 'P3V3'], ['2', '2', 'I2C_SCL']], { Value: '4.7kΩ' });
  const report = auditNetlist(enetBoard([mcu, sensor, sda, scl]), {
    rails: { GND: 0, P3V3: 3.3 }, rules: ['I2C_PULLUP_MISSING'] });
  assert.equal(report.findings.length, 0);
  assert.equal(report.coverage.checkedI2cBusLines, 2);
});

test('a MOSFET gate pulled to 3.3 V with no pull-down is default-on', () => {
  const mcu = enetComponent('U1', 'ESP32-C3-MINI-1', [
    ['3', '3V3', 'P3V3'], ['6', 'IO3', 'RELAY_CTRL'], ['8', 'EN', 'MCU_EN']]);
  const series = enetComponent('R22', '0603WAF330JT5E', [['1', '1', 'RELAY_CTRL'], ['2', '2', 'RELAY_G']], { Value: '33Ω' });
  const bias = enetComponent('R23', '0603WAF1003T5E', [['1', '1', 'RELAY_G'], ['2', '2', 'P3V3']], { Value: '100kΩ' });
  const mosfet = enetComponent('Q2', 'AO3400A', [['1', 'G', 'RELAY_G'], ['2', 'S', 'GND'], ['3', 'D', 'RELAY_LOW']]);
  const report = auditNetlist(enetBoard([mcu, series, bias, mosfet]), {
    rails: { GND: 0, P3V3: 3.3 }, rules: ['GATE_DEFAULT_ON'] });
  const finding = report.findings.find(item => item.rule === 'GATE_DEFAULT_ON');
  assert.ok(finding);
  assert.equal(finding.component, 'Q2');
  assert.equal(finding.resistor, 'R23');
  assert.equal(finding.biasVoltage, 3.3);
});

test('the same gate with a pull-down to ground is not flagged', () => {
  const mcu = enetComponent('U1', 'ESP32-C3-MINI-1', [
    ['3', '3V3', 'P3V3'], ['6', 'IO3', 'RELAY_CTRL'], ['8', 'EN', 'MCU_EN']]);
  const series = enetComponent('R22', '0603WAF330JT5E', [['1', '1', 'RELAY_CTRL'], ['2', '2', 'RELAY_G']], { Value: '33Ω' });
  const bias = enetComponent('R23', '0603WAF1003T5E', [['1', '1', 'RELAY_G'], ['2', '2', 'GND']], { Value: '100kΩ' });
  const mosfet = enetComponent('Q2', 'AO3400A', [['1', 'G', 'RELAY_G'], ['2', 'S', 'GND'], ['3', 'D', 'RELAY_LOW']]);
  const report = auditNetlist(enetBoard([mcu, series, bias, mosfet]), {
    rails: { GND: 0, P3V3: 3.3 }, rules: ['GATE_DEFAULT_ON'] });
  assert.equal(report.findings.length, 0);
  assert.equal(report.coverage.checkedGatePins, 1);
});

test('a receiver enable pin tied high is reported as permanently disabled', () => {
  const mcu = enetComponent('U1', 'ESP32-C3-MINI-1', [
    ['3', '3V3', 'P3V3'], ['8', 'EN', 'MCU_EN'], ['21', 'IO7', '485_DIR']]);
  const transceiver = enetComponent('U4', 'SP3485EN-L/TR', [
    ['1', 'RO', '485_RX'], ['2', 'RE#', 'P3V3'], ['3', 'DE', '485_DIR'],
    ['4', 'DI', '485_TX'], ['5', 'GND', 'GND'], ['8', 'VCC', 'P3V3']]);
  const report = auditNetlist(enetBoard([mcu, transceiver]), {
    rails: { GND: 0, P3V3: 3.3 }, rules: ['TRANSCEIVER_ENABLE_STRAPPED'] });
  const finding = report.findings.find(item => item.rule === 'TRANSCEIVER_ENABLE_STRAPPED');
  assert.ok(finding);
  assert.equal(finding.component, 'U4');
  assert.equal(finding.pinName, 'RE#');
  assert.match(finding.message, /receiver/);
});

test('a receiver enable pin driven by the controller is not flagged', () => {
  const mcu = enetComponent('U1', 'ESP32-C3-MINI-1', [
    ['3', '3V3', 'P3V3'], ['8', 'EN', 'MCU_EN'], ['21', 'IO7', '485_DIR']]);
  const transceiver = enetComponent('U4', 'SP3485EN-L/TR', [
    ['1', 'RO', '485_RX'], ['2', 'RE#', '485_DIR'], ['3', 'DE', '485_DIR'],
    ['4', 'DI', '485_TX'], ['5', 'GND', 'GND'], ['8', 'VCC', 'P3V3']]);
  const report = auditNetlist(enetBoard([mcu, transceiver]), {
    rails: { GND: 0, P3V3: 3.3 }, rules: ['TRANSCEIVER_ENABLE_STRAPPED'] });
  assert.equal(report.findings.length, 0);
  assert.equal(report.coverage.checkedEnableStraps, 2);
});
