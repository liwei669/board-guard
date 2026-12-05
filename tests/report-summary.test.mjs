import test from 'node:test';
import assert from 'node:assert/strict';
import { privateSummary } from '../src/report-summary.mjs';
test('默认分享摘要从白名单重建，嵌套连接和自由文本不外泄', () => {
  const result = privateSummary({ run: { source: 'D:/PRIVATE/design', token: 'SECRET', originalUnchanged: true,
    initial: { findings: 2 }, final: { findings: 1 }, steps: [{ index: 1, accepted: true,
      candidate: { finding: { net: 'PRIVATE_NET' } }, gate: { checks: { verify: { ok: true, detail: 'SECRET_PATH' } } } }] },
    reviews: [{ status: 'ISSUES_FOUND', source: 'SECRET', audit: { findings: [{ net: 'PRIVATE_NET' }], unverified: [] } }] });
  const text = JSON.stringify(result);
  for (const token of ['PRIVATE', 'SECRET', 'D:/']) assert.ok(!text.includes(token));
  assert.equal(result.run.initialFindings, 2); assert.equal(result.reviews[0].findings, 1);
});
