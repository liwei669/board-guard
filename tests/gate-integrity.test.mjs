import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGate, selectCandidates } from '../src/agent-loop.mjs';

// 最小网表：与 tests/agent-loop.test.mjs 同格式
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

const finding = {
  rule: 'PULLUP_RAIL_TOO_HIGH',
  component: 'U1',
  pin: '18',
  pinName: 'IO4',
  signalNet: 'I2C_SDA',
  resistor: 'R1',
  resistorPin: '1',
  railNet: '5V',
  message: 'R1 pulls I2C_SDA toward 5 V',
};
const proposal = {
  kind: 'reconnect-pullup',
  componentId: 'gge2',
  component: 'R1',
  pin: '1',
  fromNet: '5V',
  toNet: '3V3',
  expectedFingerprint: 'fingerprint',
  reason: finding.message,
};

function beforeReport({ pages = [{ violations: [] }], unverified = [] } = {}) {
  return {
    audit: { findings: [finding], unverified, proposals: [proposal] },
    eda: { drcViolations: 0, drcItems: 0, pcbDrcViolations: 0, pcbDrcIncomplete: false, pages },
    pcb: { findings: [] },
  };
}

function afterReport({ pages = [{ violations: [] }], unverified = [] } = {}) {
  return {
    audit: { findings: [], unverified, proposals: [] },
    eda: { drcViolations: 0, drcItems: 0, pcbDrcViolations: 0, pcbDrcIncomplete: false, pages },
    pcb: { findings: [{ rule: 'PCB_NET_MISMATCH', component: 'R1', pin: '1', schematicNet: '3V3', pcbNet: '5V' }] },
  };
}

const beforeNetlist = makeNetlist({ 'R1.1': '5V', 'R1.2': 'I2C_SDA', 'U1.18': 'I2C_SDA' });
const afterNetlist = makeNetlist({ 'R1.1': '3V3', 'R1.2': 'I2C_SDA', 'U1.18': 'I2C_SDA' });
const candidate = selectCandidates(beforeReport())[0];

function gate(after) {
  return evaluateGate({
    beforeReport: beforeReport(),
    afterReport: after,
    candidate,
    beforeNetlist,
    afterNetlist,
    allowedPins: [],
  });
}

test('闸门：修改前有 DRC 数据、修改后缺失 → 检查不完整，不通过', () => {
  const result = gate({ ...afterReport(), eda: { drcViolations: 0, drcItems: 0, pcbDrcViolations: 0, pcbDrcIncomplete: false } });
  assert.equal(result.passed, false);
  assert.equal(result.checks.drcComplete.ok, false);
  assert.match(result.reasons.join('；'), /缺少 DRC 数据/);
});

test('闸门：总数不变的「旧违规消失 + 新违规出现」→ 不通过', () => {
  const result = gate(afterReport({
    pages: [{ violations: [{ type: 'error', rule: 'SAFE_SPACING', primitives: [{ primitiveId: 'track-1' }] }] }],
  }));
  assert.equal(result.passed, false);
  assert.equal(result.checks.noNewDrcViolations.ok, false);
  assert.match(result.reasons.join('；'), /新 DRC 违规/);
});

test('闸门：修复后新增待确认项 → 不通过', () => {
  const result = gate(afterReport({ unverified: [{ rule: 'DRIVER_VIH_MIN', component: 'U9', pin: '3' }] }));
  assert.equal(result.passed, false);
  assert.equal(result.checks.noNewUnverified.ok, false);
  assert.match(result.reasons.join('；'), /待确认/);
});