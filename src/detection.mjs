/**
 * detection.mjs —— 独立样例的“定位命中门”
 *
 * 和 `scripts/check-case.mjs`（整板可信门：期望命中 + 无多余发现 + unverified 为空 + 覆盖一致）
 * 分开：独立验证批次里的真实工程往往有未建模的器件和模块，跑完必然留下 NO_SUPPORTED_* /
 * REPAIR_REQUIRES_REVIEW。整板可信门因此无法把它们判为 PASSED，但这不代表缺陷没被检出。
 *
 * 本门只回答一个问题：**独立作者声明的缺陷位置，当前检测路径有没有报出来？**
 * - 原理图案例：跑 auditNetlist，期望 finding 必须全部命中，且不能有声明之外的多余 finding；
 *   unverified 允许按案例逐条声明（每条都要写清为什么允许），未声明的一律算失败。
 * - 网表一致性案例：跑 diffNetlists，根因条目必须命中；允许同一根线的引脚级额外条目。
 * - 原生 DRC 案例：只核对交付的原生 DRC 报告里的条目数与指定条目类型，不重算间距。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditNetlist } from './audit.mjs';
import { diffNetlists } from './pcb-diff.mjs';

const subset = (actual, expected) => Array.isArray(expected)
  ? Array.isArray(actual) && actual.length === expected.length && expected.every((value, index) => subset(actual[index], value))
  : expected && typeof expected === 'object'
    ? Boolean(actual) && Object.entries(expected).every(([key, value]) => subset(actual[key], value))
    : actual === expected;

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));

export function loadDetectionCases(root) {
  return readJson(join(root, 'tests', 'detection', 'cases.json'));
}

function evaluateSchematicAudit(testCase, root) {
  const dir = join(root, testCase.sample);
  const config = readJson(join(dir, testCase.config));
  const report = auditNetlist(readFileSync(join(dir, testCase.input), 'utf8'), config);
  const missing = testCase.expectFindings.filter(expect => !report.findings.some(finding => subset(finding, expect)));
  const unexpected = report.findings.filter(finding => !testCase.expectFindings.some(expect => subset(finding, expect)));
  const unverified = report.unverified.map(item => item.code);
  const allowed = testCase.allowedUnverified ?? [];
  const notAllowed = unverified.filter(code => !allowed.includes(code));
  return {
    passed: !missing.length && !unexpected.length && !notAllowed.length,
    detail: { status: report.status, findings: report.findings.map(item => item.rule), missing, unexpected, unverified, notAllowed,
      checkedRules: config.rules },
  };
}

function evaluateNetlistDiff(testCase, root) {
  const dir = join(root, testCase.sample);
  const diff = diffNetlists(readFileSync(join(dir, testCase.schematic), 'utf8'), readFileSync(join(dir, testCase.pcb), 'utf8'));
  const missing = testCase.expectFindings.filter(expect => !diff.findings.some(finding => subset(finding, expect)));
  const unexpected = testCase.tolerateExtra ? []
    : diff.findings.filter(finding => !testCase.expectFindings.some(expect => subset(finding, expect)));
  return {
    passed: !missing.length && !unexpected.length,
    detail: { status: diff.status, findings: diff.findings.length, missing, unexpected,
      summary: diff.findings.map(item => `${item.rule} ${item.component}.${item.pin} ${item.schematicNet}->${item.pcbNet}`) },
  };
}

function evaluateNativeDrc(testCase, root) {
  const dir = join(root, testCase.sample);
  const drc = readJson(join(dir, testCase.drc));
  const violations = drc.violations ?? [];
  const missing = (testCase.expectItems ?? []).filter(expect => !violations.some(violation => subset(violation, expect)));
  const totalOk = testCase.expect?.totalCount !== undefined
    ? drc.totalCount === testCase.expect.totalCount
    : testCase.expect?.minTotal !== undefined ? drc.totalCount >= testCase.expect.minTotal : true;
  let countsOk = true;
  let counts = null;
  if (testCase.expectCounts) {
    const netlist = readJson(join(dir, testCase.pcbNetlist));
    const nets = new Set();
    for (const component of Object.values(netlist.components ?? {})) {
      for (const pin of Object.values(component.pinInfoMap ?? {})) if (pin.net) nets.add(pin.net);
    }
    counts = { components: Object.keys(netlist.components ?? {}).length, nets: nets.size };
    countsOk = counts.components === testCase.expectCounts.components && counts.nets === testCase.expectCounts.nets;
  }
  return {
    passed: totalOk && countsOk && !missing.length,
    detail: { state: drc.state, totalCount: drc.totalCount, counts, countsOk, missing,
      types: [...new Set(violations.map(item => item.errorType))] },
  };
}

export function evaluateDetection(testCase, root) {
  const evaluated = testCase.kind === 'schematic-audit' ? evaluateSchematicAudit(testCase, root)
    : testCase.kind === 'netlist-diff' ? evaluateNetlistDiff(testCase, root)
      : testCase.kind === 'native-drc' ? evaluateNativeDrc(testCase, root)
        : { passed: false, detail: { error: `unknown case kind: ${testCase.kind}` } };
  return { id: testCase.id, kind: testCase.kind, declaredLocation: testCase.declaredLocation ?? null, ...evaluated };
}

export function runDetection(root) {
  return loadDetectionCases(root).map(testCase => evaluateDetection(testCase, root));
}