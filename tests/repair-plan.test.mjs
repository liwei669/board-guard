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
    findings: [finding, { rule: 'I2C_MISSING_PULLUP', severity: 'error', component: 'U2', pin: '3', pinName: 'SDA', message: 'SDA has no pull-up.' }],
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
  assert.equal(built.needsHuman[0].rule, 'I2C_MISSING_PULLUP');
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

test('rendered plan is human-readable and states the project was not modified', () => {
  const markdown = renderRepairPlanMarkdown(plan());
  assert.match(markdown, /BoardGuard 修复方案（未执行）/);
  assert.match(markdown, /工程一个字节都没有改/);
  assert.match(markdown, /修改建议/);
  assert.match(markdown, /--apply/);
  assert.match(markdown, /需人工判断/);
  assert.match(markdown, /I2C_MISSING_PULLUP/);
});