import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRepairPlan, renderRepairPlanMarkdown, verifyPlan } from '../src/repair-plan.mjs';

const finding = {
  rule: 'PULLUP_RAIL_TOO_HIGH',
  severity: 'error',
  component: 'U1',
  pin: '18',
  pinName: 'IO4',
  signalNet: 'I2C_SDA',
  message: 'R1 pulls I2C_SDA toward 5 V; U1.IO4 specifies at most 3.6 V at a 3.3 V supply.',
  qualification: 'A voltage-compatibility risk under the declared undriven-input assumptions.',
  evidence: {
    publisher: 'Espressif Systems',
    document: 'ESP32-C3-MINI-1 & MINI-1U Datasheet',
    url: 'https://example.com/ds.pdf',
    pinTable: { page: 11, table: '3-1' },
  },
};
const candidate = {
  finding,
  findingKey: 'PULLUP_RAIL_TOO_HIGH|U1|18',
  action: { designator: 'R1', pin: '1', fromNet: '5V', toNet: '3V3' },
};
const report = {
  audit: {
    findings: [finding, { rule: 'I2C_PULLUP_MISSING', severity: 'error', component: 'U2', pin: '3', pinName: 'SDA', message: 'SDA has no pull-up.' }],
    unverified: [{ rule: 'X', component: 'U9', pin: '1' }],
  },
};

function plan(overrides = {}) {
  return buildRepairPlan({
    project: 'D:/boards/demo.eprj3',
    config: 'D:/boards/demo.config.json',
    projectManifestDigest: 'a'.repeat(64),
    configSha256: 'b'.repeat(64),
    report,
    candidates: [candidate],
    generatedAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  });
}

test('plan summarizes findings, proposals and human-only items', () => {
  const built = plan();
  assert.equal(built.mode, 'plan');
  assert.equal(built.approved, false);
  assert.equal(built.summary.findings, 2);
  assert.equal(built.summary.autoFixable, 1);
  assert.equal(built.summary.needsHuman, 1);
  assert.equal(built.summary.unverified, 1);
  assert.equal(built.steps[0].findingKey, 'PULLUP_RAIL_TOO_HIGH|U1|18');
  assert.equal(built.steps[0].action.toNet, '3V3');
  assert.match(built.steps[0].suggestion, /R1\.1/);
  assert.equal(built.needsHuman[0].rule, 'I2C_PULLUP_MISSING');
  assert.match(built.needsHuman[0].suggestion, /上拉/);
});

test('plan records manifest and config digests for the later apply check', () => {
  const built = plan();
  assert.equal(built.projectManifestDigest, 'a'.repeat(64));
  assert.equal(built.configSha256, 'b'.repeat(64));
  assert.deepEqual(verifyPlan(built, { projectManifestDigest: 'a'.repeat(64), configSha256: 'b'.repeat(64) }), []);
});

test('verifyPlan refuses a stale plan or a malformed file', () => {
  const built = plan();
  const stale = verifyPlan(built, { projectManifestDigest: 'c'.repeat(64), configSha256: 'b'.repeat(64) });
  assert.equal(stale.length, 1);
  assert.match(stale[0], /工程已变化/);
  const wrongConfig = verifyPlan(built, { projectManifestDigest: 'a'.repeat(64), configSha256: 'd'.repeat(64) });
  assert.match(wrongConfig[0], /配置已变化/);
  assert.ok(verifyPlan({}, { projectManifestDigest: 'a'.repeat(64), configSha256: 'b'.repeat(64) }).length >= 1);
});

test('方案全部内容、profile 与执行代码都绑定批准上下文', () => {
  const built = plan({ profileSha256: 'c'.repeat(64), runtimeFingerprint: 'd'.repeat(64) });
  const context = { projectManifestDigest: 'a'.repeat(64), configSha256: 'b'.repeat(64), profileSha256: 'c'.repeat(64), runtimeFingerprint: 'd'.repeat(64) };
  assert.deepEqual(verifyPlan(built, context), []);
  built.steps[0].action.toNet = '5V';
  assert.ok(verifyPlan(built, context).some(e => /摘要|hash/i.test(e)));
  assert.ok(verifyPlan(plan({ profileSha256: 'e'.repeat(64) }), context).length);
  assert.ok(verifyPlan(null, context).length);
});

test('rendered plan is human-readable and states the project was not modified', () => {
  const markdown = renderRepairPlanMarkdown(plan());
  assert.match(markdown, /BoardGuard 修复方案（未执行）/);
  assert.match(markdown, /工程一个字节都没有改/);
  assert.match(markdown, /修改建议/);
  assert.match(markdown, /--apply/);
  assert.match(markdown, /需人工判断/);
  assert.match(markdown, /I2C_PULLUP_MISSING/);
});
const RULES = [
  'PULLUP_RAIL_TOO_HIGH', 'ENABLE_FLOATING', 'ENABLE_HELD_LOW', 'TRANSCEIVER_ENABLE_STRAPPED',
  'TRANSLATOR_DIRECTION_STRAPPED', 'GATE_DEFAULT_ON', 'I2C_ADDRESS_CONFLICT', 'I2C_PULLUP_MISSING',
  'DRIVER_ABS_MAX', 'DRIVER_VIH_MIN', 'POWER_RAIL_UNREACHABLE', 'ENABLE_DELAY_CAP_MISWIRED',
];

test('每条真实规则都有专属修改意见，不落入通用兜底', () => {
  for (const rule of RULES) {
    const built = plan({
      report: { audit: { findings: [{ rule, component: 'U9', pin: '1', message: 'x' }], unverified: [] } },
      candidates: [],
    });
    assert.equal(built.needsHuman.length, 1);
    assert.doesNotMatch(built.needsHuman[0].suggestion, /没有通用建议/, rule);
  }
});

test('多器件发现用统一 findingKey：同一问题不会既算可修又算需人工', () => {
  const multi = {
    rule: 'I2C_ADDRESS_CONFLICT',
    key: 'I2C_ADDRESS_CONFLICT|U2,U3|4,7',
    component: null,
    pin: '',
    message: 'U2 and U3 share address 0x48 on I2C1.',
    evidence: { publisher: 'X', document: 'Y' },
  };
  const built = buildRepairPlan({
    project: 'p', config: 'c', projectManifestDigest: 'a'.repeat(64), configSha256: 'b'.repeat(64),
    report: { audit: { findings: [multi], unverified: [] } },
    candidates: [{ finding: multi, findingKey: multi.key, action: { designator: 'U3', pin: '4', fromNet: 'GND', toNet: 'VCC' } }],
    generatedAt: '2026-12-05T00:00:00.000Z',
  });
  assert.equal(built.summary.autoFixable, 1);
  assert.equal(built.summary.needsHuman, 0);
});

test('方案展示真正支撑判定的电压表，而不只有引脚表', () => {
  const withVoltage = {
    ...finding,
    evidence: {
      ...finding.evidence,
      voltageTable: { page: 21, table: '6-3', row: 'VIH', conditions: '3.3 V, 25 C' },
    },
  };
  const built = plan({
    report: { audit: { findings: [withVoltage], unverified: [] } },
    candidates: [{ ...candidate, finding: withVoltage }],
  });
  const markdown = renderRepairPlanMarkdown(built);
  assert.match(markdown, /电压表/);
  assert.match(markdown, /第 21 页/);
  assert.match(markdown, /行 VIH/);
});
