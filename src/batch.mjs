/**
 * batch.mjs —— 批量审查的纯逻辑部分（不启动 EDA、不写文件）
 *
 * 用途：给 CI / 打样前巡检一个可接流水线的退出码契约。一行 manifest 列出
 * 「工程 + 配置」，逐块跑 review-project，汇总成机读结果；单块失败不掩盖其他块。
 *
 * 退出码（与 scripts/agent-batch.mjs 保持一致）：
 *   0 全部工程无发现、无待确认
 *   2 至少一块有电气发现（需要看报告）
 *   3 有工程需要人工（无发现但有待确认 / 未参与核对的 PCB）
 *   4 有工程执行失败（打开失败、配置错误等）
 *
 * 边界：这里只做「审查 + 汇总」，不写回任何工程；自动修复仍走 agent-run。
 */

/** 单块工程的结论 → 严重度排名；排名与退出码数值无关，取「最坏一块」后再映射退出码。 */
const SEVERITY = { pass: 0, review: 1, findings: 2, error: 3 };
const EXIT_BY_VERDICT = { pass: 0, review: 3, findings: 2, error: 4 };

/** 从单块审查结果 JSON 里取出汇总所需的计数。 */
export function summarizeReview(review) {
  const audit = review?.audit || {};
  const findings = Array.isArray(audit.findings) ? audit.findings.length : 0;
  const unverified = Array.isArray(audit.unverified) ? audit.unverified.length : 0;
  const proposals = Array.isArray(audit.proposals) ? audit.proposals.length : 0;
  const pcbFindings = Array.isArray(review?.pcb?.findings) ? review.pcb.findings.length : 0;
  const status = typeof review?.status === 'string' ? review.status : 'UNKNOWN';
  return { status, findings, unverified, proposals, pcbFindings,
    pcbDrcViolations: review?.eda?.pcbDrcViolations ?? 0 };
}

/** 单块工程在批量汇总里的结论分类。 */
export function classifyRow(row) {
  if (row.error) return 'error';
  if (row.findings > 0 || row.pcbFindings > 0 || row.pcbDrcViolations > 0 || row.status === 'ISSUES_FOUND') return 'findings';
  if (row.unverified > 0 || row.status === 'REVIEW_REQUIRED') return 'review';
  if (row.status === 'SUPPORTED_RULE_PASSED' || row.status === 'PASSED') return 'pass';
  // UNKNOWN / 其他状态按「需要人看」处理，绝不默认通过。
  return 'review';
}

/**
 * 汇总多块工程。rows 每项形如
 * { label, project, config, exitCode, error?, status, findings, unverified, proposals, pcbFindings }
 */
export function aggregateBatch(rows) {
  const summarized = rows.map(row => ({ ...row, verdict: classifyRow(row) }));
  const totals = { projects: summarized.length, passed: 0, withFindings: 0, needsReview: 0, failed: 0, findings: 0, unverified: 0, pcbFindings: 0 };
  for (const row of summarized) {
    if (row.verdict === 'pass') totals.passed++;
    else if (row.verdict === 'findings') totals.withFindings++;
    else if (row.verdict === 'review') totals.needsReview++;
    else totals.failed++;
    totals.findings += row.findings || 0;
    totals.unverified += row.unverified || 0;
    totals.pcbFindings += row.pcbFindings || 0;
  }
  const exitCode = batchExitCode(summarized);
  return { generatedAt: new Date().toISOString(), totals, exitCode, rows: summarized };
}

/** 批量退出码：执行失败 > 有发现 > 需人工 > 全过。 */
export function batchExitCode(rows) {
  let worst = SEVERITY.pass;
  for (const row of rows) {
    const verdict = row.verdict || classifyRow(row);
    const severity = SEVERITY[verdict];
    if (severity > worst) worst = severity;
  }
  const verdict = Object.keys(SEVERITY).find(key => SEVERITY[key] === worst);
  return EXIT_BY_VERDICT[verdict];
}

/** 退出码 → 一句人话，便于 CI 日志直接读。 */
export function exitCodeText(code) {
  if (code === 0) return '全部工程通过（无发现、无待确认）';
  if (code === 2) return '有电气发现，需要看报告';
  if (code === 3) return '有工程需要人工（待确认或 PCB 未参与核对）';
  return '有工程执行失败';
}
