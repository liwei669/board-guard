import test from 'node:test';
import assert from 'node:assert/strict';
import { assessReview, inspectionProblems, uncertaintyKey } from '../src/review-result.mjs';
import { aggregateBatch } from '../src/batch.mjs';
const make = () => ({ audit: { status: 'SUPPORTED_RULE_PASSED', findings: [], unverified: [] }, pcb: { diffs: [], findings: [] },
  eda: { drcViolations: 0, drcItems: 0, pcbDrcViolations: 0, pages: [{ page: 'P1', ready: true, violations: [] }], pcbs: [] } });

test('PCB 原生 DRC 0→1 必须阻断整板通过', () => {
  const r = make(); r.eda.pcbDrcViolations = 1;
  assert.equal(assessReview(r).status, 'ISSUES_FOUND');
  assert.equal(assessReview(r).exitCode, 2);
});
test('原理图检查失败或图页缺失不能伪装为 0 违规', () => {
  const r = make(); r.eda.pages[0] = { page: 'P1', error: 'export failed' };
  assert.equal(assessReview(r).status, 'REVIEW_REQUIRED');
  r.eda.pages = []; assert.ok(inspectionProblems(r.eda).length);
});
test('PCB-only 发现的批量退出码保持为 2', () => {
  const result = aggregateBatch([{ status: 'ISSUES_FOUND', findings: 0, unverified: 0, pcbFindings: 1, exitCode: 2 }]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.totals.withFindings, 1);
});
test('同一引脚的不同待确认原因不能碰撞', () => {
  assert.notEqual(uncertaintyKey({ code: 'A', component: 'U1', pin: '1' }), uncertaintyKey({ code: 'B', component: 'U1', pin: '1' }));
});
test('原生图页清单与结果数量相同但身份不同也必须拒绝', () => {
  const r = make(); r.eda.manifest = { pages: ['P2'], pcbs: [] };
  assert.equal(assessReview(r).complete, false);
});

test('PCB 枚举失败、文件存在却零检查和缺少违规对象均不能通过', () => {
  const r = make(); r.eda.pcbEnumerationError = 'timeout';
  assert.equal(assessReview(r).status, 'REVIEW_REQUIRED');
  delete r.eda.pcbEnumerationError; r.eda.pcbFilesPresent = 1;
  assert.equal(assessReview(r).status, 'REVIEW_REQUIRED');
  r.eda.pcbs = [{ uuid: 'B1', ready: true, drc: { state: 'failed', totalCount: 1, failedItems: 0, violations: [] } }];
  assert.ok(inspectionProblems(r.eda).some(p => p.includes('PCB')));
});
