#!/usr/bin/env node
// 独立样例的“定位命中门”命令行入口。
//
// 用法：node scripts/check-detection.mjs [case-05 ...]
// 退出码：0 全部通过；2 有未通过；1 运行错误。
// 与 scripts/check-case.mjs 的分工见 src/detection.mjs 顶部说明。

import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateDetection, loadDetectionCases } from '../src/detection.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
try {
  const selected = process.argv.slice(2);
  const cases = loadDetectionCases(root).filter(testCase => !selected.length || selected.includes(testCase.id));
  if (!cases.length) throw new Error('No detection case matched the given ids');
  const results = cases.map(testCase => evaluateDetection(testCase, root));
  const failed = results.filter(result => !result.passed);
  mkdirSync(resolve(root, 'out/detection'), { recursive: true });
  writeFileSync(resolve(root, 'out/detection/results.json'), `${JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2)}\n`);
  for (const result of results) {
    const status = result.passed ? 'PASSED' : 'FAILED';
    const extra = result.kind === 'schematic-audit'
      ? `rules=${result.detail.checkedRules.join('+')} findings=${result.detail.findings.length} unverified=${result.detail.unverified.length}`
      : result.kind === 'netlist-diff' ? `findings=${result.detail.findings} status=${result.detail.status}`
        : `totalCount=${result.detail.totalCount} ${(result.detail.types ?? []).join(',')}`;
    console.log(`${result.id.padEnd(20)} ${status.padEnd(7)} declared=${String(result.declaredLocation ?? '-')}  ${extra}`);
    if (!result.passed) console.log(JSON.stringify(result.detail, null, 2));
  }
  console.log(`\n${results.length - failed.length}/${results.length} 通过；明细 out/detection/results.json`);
  process.exitCode = failed.length ? 2 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}