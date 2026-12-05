import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGate, findingKey, findingLocation, pinNetDelta, selectCandidates, stepReportRow } from '../src/agent-loop.mjs';

// 最小可用的嘉立创 2.0.0 网表：pinNets 形如 { 'R1.1': '5V', 'U1.18': 'I2C_SDA' }
function makeNetlist(pinNets) {
  const components = {};
  const byDesignator = new Map();
  for (const [key, net] of Object.entries(pinNets)) {
    const dot = key.indexOf('.');
    const designator = key.slice(0, dot);
    const pin = key.slice(dot + 1);
    if (!byDesignator.has(designator)) {
      const id = `gge${byDesignator.size + 1}`;
      byDesignator.set(designator, { id, props: { Designator: designator }, pinInfoMap: {} });
      components[id] = byDesignator.get(designator);
    }
    byDesignator.get(designator).pinInfoMap[pin] = { name: `P${pin}`, number: pin, net };
  }
  return JSON.stringify({ version: '2.0.0', projectId: 'test', components });
}

const pullupFinding = {
  rule: 'PULLUP_RAIL_TOO_HIGH',
  component: 'U1',
  pin: '18',
  pinName: 'IO4',
  signalNet: 'I2C_SDA',
  resistor: 'R1',
  resistorPin: '1',
  railNet: '5V',
  pullupVoltage: 5,
  supplyVoltage: 3.3,
  highInputLimit: 3.6,
  message: 'R1 pulls I2C_SDA toward 5 V',
};
const pullupProposal = {
  kind: 'reconnect-pullup',
  componentId: 'gge2',
  component: 'R1',
  pin: '1',
  fromNet: '5V',
  toNet: '3V3',
  expectedFingerprint: 'fingerprint',
  reason: pullupFinding.message,
};

function beforeReport() {
  return {
    audit: { findings: [pullupFinding], unverified: [], proposals: [pullupProposal] },
    eda: { drcViolations: 5, drcItems: 53, pcbDrcViolations: 0, pcbDrcIncomplete: false, pages: [{ page: 'P1', violations: [] }], pcbs: [] },
    pcb: { findings: [] },
  };
}

function afterReport({ findings = [], pcbFindings = [{ rule: 'PCB_NET_MISMATCH', component: 'R1', pin: '1', schematicNet: '3V3', pcbNet: '5V' }], drcViolations = 5, drcItems = 53 } = {}) {
  return {
    audit: { findings, unverified: [], proposals: [] },
    eda: { drcViolations, drcItems, pcbDrcViolations: 0, pcbDrcIncomplete: false, pages: [{ page: 'P1', violations: [] }], pcbs: [] },
    pcb: { findings: pcbFindings },
  };
}

const beforeNetlist = makeNetlist({ 'R1.1': '5V', 'R1.2': 'I2C_SDA', 'U1.18': 'I2C_SDA' });
const afterNetlist = makeNetlist({ 'R1.1': '3V3', 'R1.2': 'I2C_SDA', 'U1.18': 'I2C_SDA' });

function candidate() {
  return selectCandidates(beforeReport())[0];
}

test('闸门拒绝同一引脚变更夹带阻值变化、失败图页、图页删除或检查覆盖缩水', () => {
  const mutated = JSON.parse(afterNetlist); mutated.components.gge1.props.Value = '100k';
  const evaluate = (after, text = afterNetlist, before = beforeReport()) => evaluateGate({
    beforeReport: before, afterReport: after, candidate: candidate(), beforeNetlist, afterNetlist: text });
  assert.equal(evaluate(afterReport(), JSON.stringify(mutated)).checks.componentInvariants.ok, false);
  const failed = afterReport(); failed.eda.pages[0].error = 'export timeout';
  assert.equal(evaluate(failed).checks.drcComplete.ok, false);
  const removed = afterReport(); removed.eda.pages = [];
  assert.equal(evaluate(removed).passed, false);
  const before = beforeReport(); before.audit.coverage = { checkedPullups: 1 };
  const fewer = afterReport(); fewer.audit.coverage = { checkedPullups: 0 };
  assert.equal(evaluate(fewer, afterNetlist, before).checks.coverageNotReduced.ok, false);
});

test('候选：提案位置在电阻上、发现位置在 GPIO 上，也能按 resistor/resistorPin 对上', () => {
  const candidates = selectCandidates(beforeReport());
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].finding.rule, 'PULLUP_RAIL_TOO_HIGH');
  assert.deepEqual(candidates[0].action, { designator: 'R1', pin: '1', fromNet: '5V', toNet: '3V3' });
  assert.equal(candidates[0].findingKey, 'PULLUP_RAIL_TOO_HIGH|U1|18');
});

test('候选：提案对应的发现已不在报告里（陈旧提案）→ 不选', () => {
  const report = beforeReport();
  report.audit.findings = [];
  assert.deepEqual(selectCandidates(report), []);
});

test('候选：没有 findings/proposals 字段的报告 → 空列表，不猜', () => {
  assert.deepEqual(selectCandidates({}), []);
  assert.deepEqual(selectCandidates({ audit: { findings: [pullupFinding] } }), []);
});

test('网表差异：只报改动的引脚，带 from/to', () => {
  const delta = pinNetDelta(beforeNetlist, afterNetlist);
  assert.deepEqual(delta, [{ key: 'R1.1', component: 'R1', pin: '1', fromNet: '5V', toNet: '3V3' }]);
  assert.deepEqual(pinNetDelta(afterNetlist, afterNetlist), []);
});

test('闸门：目标发现消失 + 无新发现 + 只动一个引脚 + DRC 不增 + PCB 差异在预期引脚 → 通过', () => {
  const gate = evaluateGate({
    beforeReport: beforeReport(),
    afterReport: afterReport(),
    candidate: candidate(),
    beforeNetlist,
    afterNetlist,
  });
  assert.equal(gate.passed, true, gate.reasons.join('；'));
  assert.equal(gate.checks.targetFindingRemoved.ok, true);
  assert.equal(gate.checks.netlistDelta.ok, true);
  assert.equal(gate.checks.pcbDiffOnlyExpectedPins.ok, true);
});

test('闸门：目标发现没消失 → 不过', () => {
  const gate = evaluateGate({
    beforeReport: beforeReport(),
    afterReport: afterReport({ findings: [pullupFinding] }),
    candidate: candidate(),
    beforeNetlist,
    afterNetlist,
  });
  assert.equal(gate.passed, false);
  assert.equal(gate.checks.targetFindingRemoved.ok, false);
  assert.match(gate.reasons.join('；'), /目标发现没有消失/);
});

test('闸门：出现新的电气发现 → 不过', () => {
  const newFinding = { rule: 'ENABLE_FLOATING', component: 'U1', pin: '3' };
  const gate = evaluateGate({
    beforeReport: beforeReport(),
    afterReport: afterReport({ findings: [newFinding] }),
    candidate: candidate(),
    beforeNetlist,
    afterNetlist,
  });
  assert.equal(gate.passed, false);
  assert.equal(gate.checks.noNewFindings.ok, false);
  assert.match(gate.reasons.join('；'), /新电气发现/);
});

test('闸门：改动了提案之外的引脚 → 不过', () => {
  const extraNetlist = makeNetlist({ 'R1.1': '3V3', 'R1.2': 'GND', 'U1.18': 'I2C_SDA' });
  const gate = evaluateGate({
    beforeReport: beforeReport(),
    afterReport: afterReport(),
    candidate: candidate(),
    beforeNetlist,
    afterNetlist: extraNetlist,
  });
  assert.equal(gate.passed, false);
  assert.equal(gate.checks.netlistDelta.ok, false);
  assert.match(gate.reasons.join('；'), /网表差异与提案不一致/);
});

test('闸门：原理图 DRC 变多 → 不过', () => {
  const gate = evaluateGate({
    beforeReport: beforeReport(),
    afterReport: afterReport({ drcViolations: 6, drcItems: 60 }),
    candidate: candidate(),
    beforeNetlist,
    afterNetlist,
  });
  assert.equal(gate.passed, false);
  assert.equal(gate.checks.schematicDrcNotWorse.ok, false);
});

test('闸门：PCB 出现预期之外的差异 → 不过', () => {
  const gate = evaluateGate({
    beforeReport: beforeReport(),
    afterReport: afterReport({ pcbFindings: [
      { rule: 'PCB_NET_MISMATCH', component: 'R1', pin: '1' },
      { rule: 'PCB_PIN_MISSING', component: 'U9', pin: '7' },
    ] }),
    candidate: candidate(),
    beforeNetlist,
    afterNetlist,
  });
  assert.equal(gate.passed, false);
  assert.equal(gate.checks.pcbDiffOnlyExpectedPins.ok, false);
  assert.deepEqual(gate.checks.pcbDiffOnlyExpectedPins.unexpectedPcb, ['PCB_PIN_MISSING|U9|7']);
});

test('闸门：之前修过的引脚造成的 PCB 差异仍算预期（多步不互相打架）', () => {
  const gate = evaluateGate({
    beforeReport: beforeReport(),
    afterReport: afterReport({ pcbFindings: [
      { rule: 'PCB_NET_MISMATCH', component: 'R1', pin: '1' },
      { rule: 'PCB_NET_MISMATCH', component: 'R2', pin: '1' },
    ] }),
    candidate: candidate(),
    beforeNetlist,
    afterNetlist,
    allowedPins: [{ component: 'R2', pin: '1' }],
  });
  assert.equal(gate.passed, true, gate.reasons.join('；'));
});

test('报告行：把目标、动作与六项闸门排成一行', () => {
  const gate = evaluateGate({
    beforeReport: beforeReport(),
    afterReport: afterReport(),
    candidate: candidate(),
    beforeNetlist,
    afterNetlist,
  });
  const row = stepReportRow({
    index: 1,
    candidate: candidate(),
    gate,
    accepted: true,
  });
  assert.equal(row.length, 7);
  assert.equal(row[0], 1);
  assert.match(row[1], /PULLUP_RAIL_TOO_HIGH @ U1\.18/);
  assert.match(row[2], /R1\.1 5V → 3V3/);
  assert.equal(row[6], '保留');
});

test('findingKey：规则 + 位置，缺失字段用空串', () => {
  assert.equal(findingKey({ rule: 'X', component: 'U1', pin: '2' }), 'X|U1|2');
  assert.equal(findingKey({ rule: 'X', component: 'U1' }), 'X|U1|');
});

test('findingKey：多器件发现优先用自带 key，避免不同总线的冲突互相覆盖', () => {
  const finding = { rule: 'I2C_ADDRESS_CONFLICT', components: ['U5', 'U6'], key: 'I2C_ADDRESS_CONFLICT|U5+U6|SDA/SCL@0x48' };
  assert.equal(findingKey(finding), 'I2C_ADDRESS_CONFLICT|U5+U6|SDA/SCL@0x48');
  assert.equal(findingKey({ rule: 'X', component: '', pin: '', key: '' }), 'X||');
});

test('findingLocation：单器件打印位号.引脚，多器件发现打印位号列表', () => {
  assert.equal(findingLocation({ component: 'U1', pin: '18' }), 'U1.18');
  assert.equal(findingLocation({ component: 'U1' }), 'U1');
  assert.equal(findingLocation({ components: ['U5', 'U6'] }), 'U5+U6');
  assert.equal(findingLocation({}), '');
});

const i2cFinding = {
  rule: 'I2C_ADDRESS_CONFLICT',
  components: ['U5', 'U6'],
  address7Bit: '0x48',
  sdaNet: 'I2C_SDA',
  sclNet: 'I2C_SCL',
  key: 'I2C_ADDRESS_CONFLICT|U5+U6|I2C_SDA/I2C_SCL@0x48',
  message: 'U5, U6 share I2C_SDA/I2C_SCL and all respond to 0x48.',
};
const i2cProposal = {
  kind: 'relocate-address-pin',
  componentId: 'gge5',
  component: 'U5',
  pin: '4',
  fromNet: 'VSS',
  toNet: 'P3V3',
  busSda: 'I2C_SDA',
  busScl: 'I2C_SCL',
  address7Bit: '0x48',
  toAddress: '0x49',
  expectedFingerprint: 'fingerprint',
  reason: '把 U5 的地址脚 4 从 VSS 改到 P3V3。',
};

test('候选：I2C 地址冲突按总线 + 地址匹配多器件发现，动作落在地址脚', () => {
  const report = {
    audit: { findings: [i2cFinding], unverified: [], proposals: [i2cProposal] },
    eda: { drcViolations: 0, drcItems: 0, pcbDrcViolations: 0, pcbDrcIncomplete: false },
    pcb: { findings: [] },
  };
  const candidates = selectCandidates(report);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].finding, i2cFinding);
  assert.equal(candidates[0].findingKey, i2cFinding.key);
  assert.deepEqual(candidates[0].action, { designator: 'U5', pin: '4', fromNet: 'VSS', toNet: 'P3V3' });
});

test('候选：I2C 提案的总线或地址对不上 → 不选，避免错配', () => {
  for (const proposal of [
    { ...i2cProposal, busSda: 'OTHER_SDA' },
    { ...i2cProposal, address7Bit: '0x50' },
    { ...i2cProposal, component: 'U7' },
  ]) {
    const report = { audit: { findings: [i2cFinding], unverified: [], proposals: [proposal] } };
    assert.deepEqual(selectCandidates(report), [], JSON.stringify(proposal));
  }
});

test('闸门：改接地址脚（VSS → P3V3）也只允许这一个引脚变化', () => {
  const beforeI2c = makeNetlist({ 'U5.1': 'I2C_SCL', 'U5.4': 'VSS', 'U5.5': 'P3V3', 'U5.6': 'I2C_SDA', 'U6.4': 'VSS' });
  const afterI2c = makeNetlist({ 'U5.1': 'I2C_SCL', 'U5.4': 'P3V3', 'U5.5': 'P3V3', 'U5.6': 'I2C_SDA', 'U6.4': 'VSS' });
  const report = {
    audit: { findings: [i2cFinding], unverified: [], proposals: [i2cProposal] },
    eda: { drcViolations: 2, drcItems: 10, pcbDrcViolations: 0, pcbDrcIncomplete: false, pages: [{ page: 'P1', violations: [] }], pcbs: [] },
    pcb: { findings: [] },
  };
  const after = {
    audit: { findings: [], unverified: [], proposals: [] },
    eda: { drcViolations: 2, drcItems: 10, pcbDrcViolations: 0, pcbDrcIncomplete: false, pages: [{ page: 'P1', violations: [] }], pcbs: [] },
    pcb: { findings: [] },
  };
  const gate = evaluateGate({
    beforeReport: report,
    afterReport: after,
    candidate: selectCandidates(report)[0],
    beforeNetlist: beforeI2c,
    afterNetlist: afterI2c,
  });
  assert.equal(gate.passed, true, gate.reasons.join('；'));
  const row = stepReportRow({ index: 1, candidate: selectCandidates(report)[0], gate, accepted: true });
  assert.match(row[1], /I2C_ADDRESS_CONFLICT @ U5\+U6/);
  assert.match(row[2], /U5\.4 VSS → P3V3/);
});
