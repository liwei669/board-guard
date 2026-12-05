import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { auditNetlist } from '../src/audit.mjs';

// 这一组测试盯住「数据手册建模」的四个新 profile：AP63200 家族、AP2112、
// AO3401A（P 沟道）、LM386。约定：profile 的参数逐条来自 docs/datasheets/
// 下的 PDF，测试只验证规则照着 profile 判定，不验证器件参数本身。
const RAILS = { VSS: 0, P3V3: 3.3, P5V: 5, P12V: 12, PM_GATE: 0 };

const part = (designator, deviceName, pins, extra = {}) => ({
  props: { Designator: designator, DeviceName: deviceName, 'Manufacturer Part': extra.mpn || '', ...extra.props },
  pinInfoMap: Object.fromEntries(Object.entries(pins).map(([number, [name, net]]) => [number, { name, net }])),
});

const netlist = components => JSON.stringify({ version: '2.0.0', projectId: 'part-profile-test', components });
const audit = (text, rules, extra = {}) => auditNetlist(text, { rails: RAILS, rules, ...extra });

const resistor = (designator, from, to) => part(designator, '', { 1: ['1', from], 2: ['2', to] }, { props: { Value: '10k' } });
const zener = (designator, anodeNet, cathodeNet) => part(designator, 'BZT52C10', { 1: ['C', cathodeNet], 2: ['A', anodeNet] });

// SOT-23 三引脚的编号在这份手册里没有印出，profile 只声明 G/S/D 名称；
// 网表里引脚名与手册一致时规则应当照常工作。
const pfet = (gateNet, sourceNet = 'P12V', drainNet = 'LOAD') => part('Q901', 'AO3401A_C306862', {
  1: ['G', gateNet], 2: ['S', sourceNet], 3: ['D', drainNet],
}, { mpn: 'AO3401A' });

test('P-channel gate tied to 0 V with nothing else on the net is a default-on finding', () => {
  const report = audit(netlist({ q1: pfet('PM_GATE') }), ['GATE_DEFAULT_ON']);
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings.length, 1);
  const [finding] = report.findings;
  assert.equal(finding.rule, 'GATE_DEFAULT_ON');
  assert.equal(finding.method, 'pmos-gate-tied-low');
  assert.equal(finding.component, 'Q901');
  assert.equal(finding.pin, '1');
  assert.equal(finding.pinName, 'G');
  assert.equal(finding.sourceNet, 'P12V');
  assert.equal(finding.sourceVoltage, 12);
  assert.equal(finding.threshold, 2);
  assert.equal(report.coverage.checkedPmosGates, 1);
  assert.equal(report.unverified.length, 0);
});

test('P-channel gate held low through a resistor is still default-on', () => {
  const report = audit(netlist({ q1: pfet('PM_GATE'), r1: resistor('R901', 'PM_GATE', 'VSS') }),
    ['GATE_DEFAULT_ON']);
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].method, 'pmos-gate-tied-low');
});

test('a gate-source zener clamp marks a deliberate always-on reverse-protection path', () => {
  // 反向保护：栅极经 10k 下拉、栅-源再并一颗齐纳；输入反接时 Vgs 被拉回 0 关断。
  const report = audit(netlist({
    q1: pfet('PM_GATE'),
    r1: resistor('R901', 'PM_GATE', 'VSS'),
    d1: zener('D901', 'PM_GATE', 'P12V'),
  }), ['GATE_DEFAULT_ON']);
  assert.equal(report.status, 'SUPPORTED_RULE_PASSED');
  assert.equal(report.findings.length, 0);
  assert.equal(report.coverage.checkedPmosGates, 0);
  assert.equal(report.unverified.length, 0);
});

test('P-channel gate pulled up to its own source rail is off by default', () => {
  const report = audit(netlist({ q1: pfet('PM_GATE'), r1: resistor('R901', 'PM_GATE', 'P12V') }),
    ['GATE_DEFAULT_ON']);
  assert.equal(report.status, 'SUPPORTED_RULE_PASSED');
  assert.equal(report.findings.length, 0);
});

const lm386 = input2Net => part('U901', 'LM386N-1', {
  1: ['GAIN', ''], 2: ['-INPUT', input2Net], 3: ['+INPUT', 'AUDIO_IN'], 4: ['GND', 'VSS'],
  5: ['VOUT', 'SPK'], 6: ['VS', 'P5V'], 7: ['BYPASS', ''], 8: ['GAIN', ''],
}, { mpn: 'LM386' });

test('an LM386 input tied to a 3.3 V rail exceeds the ±0.4 V absolute limit', () => {
  const report = audit(netlist({ u1: lm386('P3V3') }), ['DRIVER_ABS_MAX']);
  assert.equal(report.status, 'ISSUES_FOUND');
  const absFindings = report.findings.filter(finding => finding.rule === 'DRIVER_ABS_MAX');
  assert.equal(absFindings.length, 1);
  const [finding] = absFindings;
  assert.equal(finding.component, 'U901');
  assert.equal(finding.pin, '2');
  assert.equal(finding.net, 'P3V3');
  assert.equal(finding.limit, 0.4);
  assert.equal(finding.voltage, 3.3);
  assert.equal(finding.method, 'declared-rail');
  assert.match(finding.message, /0\.4 V/);
});

test('an LM386 input on the 0 V rail stays inside the absolute limit', () => {
  const report = audit(netlist({ u1: lm386('VSS') }), ['DRIVER_ABS_MAX']);
  assert.equal(report.findings.length, 0);
  const record = report.coverage.interfaceChecks.find(entry => entry.pin === '2');
  assert.equal(record.verdict, 'WITHIN');
  assert.equal(record.voltage, 0);
  // +INPUT 仍是未建模信号网，所以整体结论是待确认而不是通过。
  assert.equal(report.status, 'REVIEW_REQUIRED');
});

test('a modelled driver at 5 V on an LM386 input is reported through the driver rail', () => {
  const driver = part('IC901', 'ESP32-C3-MINI-1', {
    3: ['3V3', 'P5V'], 23: ['IO9', 'AUDIO_IN'], 11: ['GND', 'VSS'],
  }, { mpn: 'ESP32-C3-MINI-1' });
  const report = audit(netlist({ u1: lm386('AUDIO_IN'), ic1: driver }), ['DRIVER_ABS_MAX']);
  const finding = report.findings.find(entry => entry.rule === 'DRIVER_ABS_MAX' && entry.pin === '3');
  assert.ok(finding, 'expected the +INPUT pin to be judged');
  assert.equal(finding.method, 'direct');
  assert.equal(finding.component, 'U901');
  assert.equal(finding.driver.component, 'IC901');
  assert.equal(finding.driver.rail, 'P5V');
  assert.equal(finding.limit, 0.4);
});

test('an LM386 input on an unmodelled signal net is left unverified, not passed', () => {
  const report = audit(netlist({ u1: lm386('AUDIO_IN') }), ['DRIVER_ABS_MAX']);
  assert.equal(report.findings.length, 0);
  assert.ok(report.unverified.some(entry => entry.code === 'UNVERIFIED_INPUT_VOLTAGE'
    && entry.component === 'U901' && entry.pin === '2'));
});

const buck = vinNet => part('U902', 'AP63205WU-7', {
  1: ['FB', 'P5V'], 2: ['EN', vinNet], 3: ['VIN', vinNet], 4: ['GND', 'VSS'], 5: ['SW', 'SW'], 6: ['BST', 'BST'],
}, { mpn: 'AP63205WU-7' });

const TWO_MODES = {
  'nominal-12V': { activeRails: ['P12V', 'P5V', 'P3V3'] },
  'usb-backup': { activeRails: ['P5V', 'P3V3'] },
};

test('a mode-scoped converter input is not called unreachable when one declared mode powers it', () => {
  const report = audit(netlist({ u1: buck('P12V') }), ['POWER_RAIL_UNREACHABLE'], { powerModes: TWO_MODES });
  assert.equal(report.status, 'SUPPORTED_RULE_PASSED');
  assert.equal(report.findings.length, 0);
  assert.equal(report.coverage.checkedSupplyPins, 1);
});

test('a mode-scoped converter input powered by no declared mode is still a finding', () => {
  const report = audit(netlist({ u1: buck('P12V') }), ['POWER_RAIL_UNREACHABLE'], {
    powerModes: { 'usb-backup': { activeRails: ['P5V', 'P3V3'] } },
  });
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].modeScoped, true);
  assert.equal(report.findings[0].mode, null);
  assert.match(report.findings[0].message, /no declared power mode/);
});

// 2026-12-04 新增的六个主控/电源 profile：CH224K、MPQ4576、MP20051DQ-LF-Z、
// ESP32-WROVER-IE、SPX3819M5-L-3-3/TR、LM2596S-5.0。下面每个用例只用合成网表
// 验证「规则照着 profile 字段判定」，器件参数本身由手册副本 + SHA-256 用例盯住。
// 板上 MPQ4576 没有厂家型号，profile 按 deviceName 匹配，合成网表也一样不填 MPN。
const mps4576 = inNet => part('U101', 'MPQ4576', {
  8: ['IN', inNet], 12: ['EN/SYNC', 'EN_TIMING'], 7: ['GND', 'VSS'],
});

test('MPQ4576 input is reachable in the declared 50 V mode and counted as evaluated', () => {
  const report = audit(netlist({ u1: mps4576('P50V') }), ['POWER_RAIL_UNREACHABLE'], {
    rails: { VSS: 0, P50V: 50 },
    powerModes: { 'single-50V-input': { activeRails: ['P50V'] } },
  });
  assert.equal(report.status, 'SUPPORTED_RULE_PASSED');
  assert.equal(report.findings.length, 0);
  assert.equal(report.coverage.checkedSupplyPins, 1);
});

test('MPQ4576 input powered by no declared mode is a mode-scoped finding', () => {
  const report = audit(netlist({ u1: mps4576('P50V') }), ['POWER_RAIL_UNREACHABLE'], {
    rails: { VSS: 0, P50V: 50, P5V: 5 },
    powerModes: { 'usb-backup': { activeRails: ['P5V'] } },
  });
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings[0].rule, 'POWER_RAIL_UNREACHABLE');
  assert.equal(report.findings[0].component, 'U101');
  assert.equal(report.findings[0].pinName, 'IN');
  assert.equal(report.findings[0].modeScoped, true);
});

// PULLUP_OVERVOLTAGE 只认 profile 里 kind: resistor 的上拉电阻，所以合成网表要带上
// 那颗 4.7 kΩ 电阻的厂家型号与供应商编号，否则规则按设计跳过（不猜未知电阻值）。
const profiledPullup = (designator, from, to) => part(designator, '', { 1: ['1', from], 2: ['2', to] }, {
  props: { Value: '4.7k', 'Manufacturer Part': '0603WAF4701T5E', 'Supplier Part': 'C23162' },
});

const es32wrover = gpioNet => part('U4', 'esp32-wrover-IE-N8R8', {
  1: ['3V3', 'P3V3'], 12: ['GPIO14', gpioNet],
});

test('an ESP32-WROVER GPIO pulled to 5 V exceeds the VDD+0.3 V input limit', () => {
  const report = audit(netlist({
    u4: es32wrover('GPIO14_N'),
    r1: profiledPullup('R401', 'GPIO14_N', 'P5V'),
  }), ['PULLUP_OVERVOLTAGE']);
  const finding = report.findings.find(entry => entry.rule === 'PULLUP_RAIL_TOO_HIGH');
  assert.ok(finding, 'expected the 5 V pull-up to be judged against the module input limit');
  assert.equal(finding.component, 'U4');
  assert.equal(finding.pin, '12');
  assert.equal(finding.highInputLimit, 3.6);
  assert.equal(finding.pullupVoltage, 5);
});

const spx = inNet => part('U301', 'SPX3819M5-L-3-3/TR', {
  1: ['IN', inNet], 2: ['GND', 'VSS'], 3: ['EN', 'EN_NET'], 5: ['OUT', 'P3V3'],
}, { mpn: 'SPX3819M5-L-3-3/TR' });

test('SPX3819 input on a rail no declared mode powers is reported dead', () => {
  const report = audit(netlist({ u1: spx('P12V') }), ['POWER_RAIL_UNREACHABLE'], {
    powerModes: { 'usb-backup': { activeRails: ['P5V', 'P3V3'] } },
  });
  assert.equal(report.status, 'ISSUES_FOUND');
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].component, 'U301');
  assert.equal(report.findings[0].modeScoped, true);
});

test('MP20051 EN tied straight to the 0 V rail is a permanently-disabled LDO', () => {
  const report = audit(netlist({
    u1: part('U201', 'MP20051DQ-LF-Z', {
      5: ['EN', 'VSS'], 7: ['IN', 'P5V'], 8: ['IN', 'P5V'], 4: ['GND', 'VSS'],
    }, { mpn: 'MP20051DQ-LF-Z' }),
  }), ['TRANSCEIVER_ENABLE_STRAPPED']);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].rule, 'TRANSCEIVER_ENABLE_STRAPPED');
  assert.equal(report.findings[0].pinName, 'EN');
  assert.equal(report.coverage.checkedEnableStraps, 1);
});

const lm2596 = onOffNet => part('U1', 'LM2596S-5.0', {
  1: ['VIN', 'P12V'], 2: ['OUT', 'SW_OUT'], 3: ['GND', 'VSS'], 4: ['FB', 'FB_NET'], 5: ['ON#/OFF', onOffNet],
}, { mpn: 'LM2596S-5.0' });

test('LM2596 ON/OFF tied to the 0 V rail is normal: the pin is active-low enable', () => {
  const report = audit(netlist({ u1: lm2596('VSS') }), ['TRANSCEIVER_ENABLE_STRAPPED']);
  assert.equal(report.findings.length, 0);
  assert.equal(report.coverage.checkedEnableStraps, 1);
});

test('LM2596 ON/OFF tied to a positive rail is a permanently-shut-down regulator', () => {
  const report = audit(netlist({ u1: lm2596('P5V') }), ['TRANSCEIVER_ENABLE_STRAPPED']);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].pinName, 'ON#/OFF');
  assert.equal(report.findings[0].net, 'P5V');
});

test('a CH224K config pin pulled to 5 V exceeds the VDD+0.5 V input limit', () => {
  const report = audit(netlist({
    u2: part('U2', 'CH224K', {
      1: ['VDD', 'P3V3'], 2: ['CFG2', 'CFG2_N'], 3: ['CFG3', 'CFG3_N'],
    }, { mpn: 'CH224K' }),
    r1: profiledPullup('R501', 'CFG2_N', 'P5V'),
  }), ['PULLUP_OVERVOLTAGE']);
  const finding = report.findings.find(entry => entry.rule === 'PULLUP_RAIL_TOO_HIGH');
  assert.ok(finding, 'expected the 5 V pull-up on CFG2 to be judged');
  assert.equal(finding.component, 'U2');
  assert.equal(finding.pin, '2');
  assert.equal(finding.pullupVoltage, 5);
});

test('every profile datasheet copy exists and matches its recorded SHA-256', t => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const profiles = JSON.parse(readFileSync(new URL('../profiles/parts.json', import.meta.url), 'utf8')).parts;
  // 精简发布包（网络差的人下载）不含 docs/datasheets/ 的手册 PDF：此时整组归档校验跳过；
  // 只要有一份存在就必须全部存在且哈希全对，避免“缺一半”的坏包混过去。
  const archived = profiles.filter(profile => /^docs\/datasheets\/.+\.pdf$/.test(profile.evidence?.localCopy || ''));
  const missing = archived.filter(profile => !existsSync(fileURLToPath(new URL(`../${profile.evidence.localCopy}`, import.meta.url))));
  if (archived.length > 0 && missing.length === archived.length) {
    t.skip('精简包未包含 docs/datasheets/ 手册 PDF，跳过归档副本校验（完整包必须逐份校验）');
    return;
  }
  assert.equal(missing.length, 0, `归档目录不完整，缺少：${missing.map(profile => profile.evidence.localCopy).join('、')}`);
  let checked = 0;
  for (const profile of profiles) {
    const evidence = profile.evidence || {};
    const label = profile.manufacturerPart || profile.deviceName;
    // 两种合法情况：手册副本归档在仓库里（localCopy + pdfSha256 必须互相对上），
    // 或者只记录了哈希、副本不在仓库（此时只校验哈希格式）。
    if (!evidence.localCopy && !evidence.pdfSha256) continue;
    if (evidence.pdfSha256) {
      assert.match(evidence.pdfSha256, /^[0-9a-f]{64}$/, `${label}: pdfSha256 missing or malformed`);
    }
    // 只校验归档在 docs/datasheets/ 下的 PDF 副本；早期 profile 用 localCopy
    // 描述「工程参考目录」这类非文件位置，不在本测试的校验范围内。
    if (!evidence.localCopy || !/^docs\/datasheets\/.+\.pdf$/.test(evidence.localCopy)) continue;
    const file = fileURLToPath(new URL(`../${evidence.localCopy}`, import.meta.url));
    assert.ok(existsSync(file), `${evidence.localCopy} does not exist`);
    assert.match(evidence.pdfSha256 || '', /^[0-9a-f]{64}$/, `${label}: pdfSha256 missing or malformed`);
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), evidence.pdfSha256,
      `${evidence.localCopy} does not match the recorded pdfSha256`);
    checked++;
  }
  assert.ok(checked >= 5, `expected at least five datasheet-backed profiles, checked ${checked}`);
  assert.ok(root.length > 0);
});