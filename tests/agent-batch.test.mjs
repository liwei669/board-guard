import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateBatch, batchExitCode, classifyRow, exitCodeText, summarizeReview } from '../src/batch.mjs';

test('summarizeReview：从审查报告里取发现/待确认/提案/PCB 差异计数', () => {
  const summary = summarizeReview({
    status: 'ISSUES_FOUND',
    audit: { findings: [{}, {}], unverified: [{}], proposals: [{}] },
    pcb: { findings: [{}, {}, {}] },
  });
  assert.deepEqual(summary, { status: 'ISSUES_FOUND', findings: 2, unverified: 1, proposals: 1, pcbFindings: 3, pcbDrcViolations: 0 });
});

test('summarizeReview：字段缺失时按 0 计，状态缺失记 UNKNOWN 而不是猜通过', () => {
  assert.deepEqual(summarizeReview({}), { status: 'UNKNOWN', findings: 0, unverified: 0, proposals: 0, pcbFindings: 0, pcbDrcViolations: 0 });
  assert.deepEqual(summarizeReview(null), { status: 'UNKNOWN', findings: 0, unverified: 0, proposals: 0, pcbFindings: 0, pcbDrcViolations: 0 });
});

test('classifyRow：按「执行失败 > 有发现 > 需人工 > 通过」的优先级分类', () => {
  assert.equal(classifyRow({ error: 'boom', findings: 5 }), 'error');
  assert.equal(classifyRow({ findings: 1, unverified: 0 }), 'findings');
  assert.equal(classifyRow({ findings: 1, unverified: 2 }), 'findings');
  assert.equal(classifyRow({ findings: 0, unverified: 1 }), 'review');
  assert.equal(classifyRow({ findings: 0, unverified: 0, status: 'REVIEW_REQUIRED' }), 'review');
  assert.equal(classifyRow({ findings: 0, unverified: 0, status: 'SUPPORTED_RULE_PASSED' }), 'pass');
  assert.equal(classifyRow({ findings: 0, unverified: 0, status: 'PASSED' }), 'pass');
  assert.equal(classifyRow({ findings: 0, unverified: 0, status: 'UNKNOWN' }), 'review');
});

test('aggregateBatch：汇总计数并按最坏一块给退出码', () => {
  const rows = [
    { label: 'a', status: 'SUPPORTED_RULE_PASSED', findings: 0, unverified: 0, proposals: 0, pcbFindings: 0 },
    { label: 'b', status: 'ISSUES_FOUND', findings: 2, unverified: 0, proposals: 1, pcbFindings: 4 },
    { label: 'c', status: 'REVIEW_REQUIRED', findings: 0, unverified: 3, proposals: 0, pcbFindings: 0 },
  ];
  const summary = aggregateBatch(rows);
  assert.equal(summary.totals.projects, 3);
  assert.equal(summary.totals.passed, 1);
  assert.equal(summary.totals.withFindings, 1);
  assert.equal(summary.totals.needsReview, 1);
  assert.equal(summary.totals.failed, 0);
  assert.equal(summary.totals.findings, 2);
  assert.equal(summary.totals.unverified, 3);
  assert.equal(summary.totals.pcbFindings, 4);
  assert.equal(summary.exitCode, 2);
  assert.equal(summary.rows[1].verdict, 'findings');
});

test('aggregateBatch：有工程执行失败时退出 4，且不抹掉其他块的结果', () => {
  const summary = aggregateBatch([
    { label: 'ok', status: 'SUPPORTED_RULE_PASSED', findings: 0, unverified: 0, proposals: 0, pcbFindings: 0 },
    { label: 'bad', error: '工程打不开', status: 'ERROR', findings: 0, unverified: 0, proposals: 0, pcbFindings: 0 },
  ]);
  assert.equal(summary.totals.failed, 1);
  assert.equal(summary.totals.passed, 1);
  assert.equal(summary.exitCode, 4);
});

test('batchExitCode：0 全过 / 3 只有待人工 / 2 有发现 / 4 有失败', () => {
  assert.equal(batchExitCode([{ verdict: 'pass' }, { verdict: 'pass' }]), 0);
  assert.equal(batchExitCode([{ verdict: 'pass' }, { verdict: 'review' }]), 3);
  assert.equal(batchExitCode([{ verdict: 'review' }, { verdict: 'findings' }]), 2);
  assert.equal(batchExitCode([{ verdict: 'findings' }, { verdict: 'error' }]), 4);
  assert.equal(batchExitCode([{ status: 'SUPPORTED_RULE_PASSED', findings: 0, unverified: 0 }]), 0);
});

test('exitCodeText：四种退出码都有人话解释', () => {
  for (const code of [0, 2, 3, 4]) assert.equal(typeof exitCodeText(code), 'string');
  assert.match(exitCodeText(0), /通过/);
  assert.match(exitCodeText(4), /失败/);
});
