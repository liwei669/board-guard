// 对外摘要只允许枚举、计数和布尔值；不转发路径、网络名、原始日志或自由文本。
const number = value => Number.isFinite(value) ? value : null;
const bool = value => typeof value === 'boolean' ? value : null;
const enumValue = (value, allowed) => allowed.includes(value) ? value : null;
export function privateSummary({ run, reviews = [], diagnosis, node = process.version, platform = process.platform } = {}) {
  return { schemaVersion: 1, generatedAt: new Date().toISOString(),
    environment: { node: /^v\d+\.\d+\.\d+$/.test(node) ? node : null, platform: enumValue(platform, ['win32', 'linux', 'darwin']) },
    run: run ? { exitCode: number(run.exitCode), stepsTaken: number(run.autonomy?.stepsTaken), stepsAccepted: number(run.autonomy?.stepsAccepted),
      initialFindings: number(run.initial?.findings), finalFindings: number(run.final?.findings), originalUnchanged: bool(run.originalUnchanged),
      gates: (run.steps || []).map(s => ({ index: number(s.index), accepted: bool(s.accepted),
        allPassed: s.gate?.checks ? Object.values(s.gate.checks).every(c => c?.ok === true) : null })) } : null,
    reviews: reviews.map(r => ({ status: enumValue(r.status, ['ISSUES_FOUND', 'REVIEW_REQUIRED', 'SUPPORTED_RULE_PASSED']),
      findings: number(r.audit?.findings?.length), unverified: number(r.audit?.unverified?.length),
      schematicDrc: number(r.eda?.drcViolations), pcbDrc: number(r.eda?.pcbDrcViolations) })),
    diagnosis: diagnosis ? { exitCode: number(diagnosis.exitCode),
      mode: enumValue(diagnosis.investigation?.status, ['LOCAL_ONLY', 'COMPLETED', 'MODEL_NOT_CONFIGURED', 'MODEL_ERROR', 'BUDGET_EXHAUSTED', 'CONTEXT_LIMIT', 'INVALID_RESPONSE', 'CANCELLED']),
      constraints: number(diagnosis.report?.findings?.length), ruleRisks: number(diagnosis.report?.ruleFindings?.length),
      unverified: number(diagnosis.report?.unverified?.length), originalUnchanged: bool(diagnosis.source?.originalUnchanged) } : null,
    privacy: '仅计数与状态；没有原件路径、网络名、引脚连接、模型原文或原始日志。' };
}
