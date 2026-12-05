import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pinNetDelta } from '../src/agent-loop.mjs';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url));
test('本轮真实 EDA 证据逐文件摘要、唯一修复差异与明确恢复事实一致', () => {
  const index = JSON.parse(read('docs/logs/autonomous-diagnosis-2026-12-05.json'));
  for (const file of index.files) {
    const bytes = read(file.path); assert.equal(bytes.length, file.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, file.path);
  }
  const prefix = 'docs/logs/autonomous-diagnosis-2026-12-05/';
  assert.deepEqual(pinNetDelta(read(`${prefix}apply-0.enet`).toString(), read(`${prefix}apply-1.enet`).toString()),
    [{ key: 'R1.1', component: 'R1', pin: '1', fromNet: '5V', toNet: '3V3' }]);
  const recovery = JSON.parse(read(`${prefix}recovery.json`));
  assert.equal(recovery.transaction.accepted, false); assert.equal(recovery.restoredByteForByte, true);
  assert.equal(recovery.reopenedPin.net, '5V'); assert.equal(recovery.originalUnchanged, true);
  assert.equal(index.hostAttempt.modelCalled, false);
  assert.ok(index.rows.every(row => row.originalUnchanged));
});
