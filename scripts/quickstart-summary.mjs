#!/usr/bin/env node
// 打印 review-project 报告的摘要，供 quickstart.ps1 / quickstart.sh 复用。
// 用法：node scripts/quickstart-summary.mjs <report.json>
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const file = process.argv[2];
if (!file) {
  console.error('用法：node scripts/quickstart-summary.mjs <report.json>');
  process.exit(1);
}
let report;
try {
  report = JSON.parse(readFileSync(file, 'utf8'));
} catch (error) {
  console.error(`读取审查报告失败：${error.message}`);
  process.exit(1);
}
const audit = report.audit || {};
const coverage = audit.coverage || {};
const modelled = coverage.modelledComponents || [];
const diffs = (report.pcb && report.pcb.diffs) || [];
const diffText = diffs.length ? diffs.map(d => d.status).join('/') : 'n/a';
const drc = report.eda || {};
const lines = [
  `   工程      : ${report.project?.name ?? '?'}`,
  `   器件/网络 : ${report.netlist?.components ?? 0} / ${report.netlist?.nets ?? 0}`,
  `   已建模    : ${modelled.length}${modelled.length ? `（${modelled.join(', ')}）` : ''}`,
  `   命中      : ${audit.findings?.length ?? 0}    待确认: ${audit.unverified?.length ?? 0}`,
  `   原理图 DRC: ${drc.drcViolations ?? 0} 条    PCB DRC: ${drc.pcbDrcViolations ?? 0} 条`,
  `   状态      : ${report.status ?? '?'}    PCB 网表一致性: ${diffText}`,
  `   报告      : ${resolve(file)}`,
];
console.log(lines.join('\n'));