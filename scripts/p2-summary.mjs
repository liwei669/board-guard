#!/usr/bin/env node
// 从本地审查报告重算 P2 正常板统计，避免表格里的数字靠手抄。
//
//   node scripts/p2-summary.mjs                 # 重算并写 out/p2-normal-boards/summary.json
//   node scripts/p2-summary.mjs --print         # 只打印 markdown 表格行
//   node scripts/p2-summary.mjs --check         # 只比对现有 summary.json 是否与报告一致
//
// 输入：docs/samples/p2-boards.json（已提交的板单）+ 各板报告（out/ 下，未入库）。
// 报告缺失时直接报错，不会用 0 或旧值兜底。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const CHECK_KEYS = ['checkedPullups', 'checkedEnablePins', 'checkedEnableStraps', 'checkedGatePins',
  'checkedPmosGates', 'checkedI2cTargets', 'checkedI2cBusLines', 'checkedInterfacePins',
  'checkedInputHighPins', 'checkedDirectionStraps', 'checkedDelayCaps', 'checkedSupplyPins'];

const args = process.argv.slice(2);
const printOnly = args.includes('--print');
const checkOnly = args.includes('--check');
const boardsPath = 'docs/samples/p2-boards.json';
const outPath = 'out/p2-normal-boards/summary.json';

const registry = JSON.parse(readFileSync(boardsPath, 'utf8'));

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${label} 读取失败（${path}）：${error.message}`);
  }
}

function countBy(list, keyOf) {
  const counts = {};
  for (const item of list) {
    const key = keyOf(item);
    counts[key] = (counts[key] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b, 'en')));
}

function rowFor(entry) {
  const report = readJson(entry.report, `${entry.id} 审查报告`);
  const config = readJson(entry.config, `${entry.id} 配置`);
  const coverage = report.audit.coverage;
  const checks = Object.fromEntries(CHECK_KEYS.map(key => [key, coverage[key] || 0]));
  const checkTotal = Object.values(checks).reduce((sum, value) => sum + value, 0);
  return {
    id: entry.id,
    board: entry.board,
    source: entry.source,
    author: entry.author,
    license: entry.license,
    projectSha256: entry.projectSha256,
    note: entry.note || '',
    config: entry.config,
    report: entry.report,
    components: coverage.components,
    reviewed: coverage.reviewedComponents,
    modelled: coverage.modelledComponents,
    familyOnly: coverage.familyOnlyComponents,
    componentsWithoutPins: coverage.componentsWithoutPins,
    findings: report.audit.findings,
    unverified: report.audit.unverified,
    checks,
    checkTotal,
    rulesEvaluated: (coverage.rules || []).length,
    declaredRails: Object.keys(config.rails || {}),
    drcSchematic: {
      violations: report.eda.drcViolations,
      items: report.eda.drcItems,
      byRule: countBy(report.eda.drcUnique || [], item => `${item.type}/${item.rule}`),
    },
    drcPcb: (report.eda.pcbs || []).map(pcb => ({
      name: pcb.name,
      state: pcb.drc?.state || 'not-run',
      totalCount: pcb.drc?.totalCount ?? null,
    })),
    netlistDiff: (report.pcb.diffs || []).map(diff => ({
      name: diff.name,
      status: diff.status,
      comparedPins: diff.coverage?.comparedPins ?? null,
      findings: diff.findings?.length ?? null,
      byRule: countBy(diff.findings || [], finding => finding.rule),
      skippedMechanical: diff.skippedMechanical || [],
      mechanicalInstances: diff.coverage?.mechanicalInstances ?? 0,
      error: diff.error || null,
    })),
    layout: (report.layout.pcbs || []).map(item => ({
      file: item.file,
      components: item.components,
      pads: item.pads,
      nets: item.nets,
      suggestions: (item.suggestions || []).length,
      estimatedReduction: item.estimatedReduction,
    })),
    status: report.status,
  };
}

const rows = registry.boards.map(rowFor);
const totals = {
  boards: rows.length,
  components: rows.reduce((n, row) => n + row.components, 0),
  reviewed: rows.reduce((n, row) => n + row.reviewed, 0),
  modelled: rows.reduce((n, row) => n + row.modelled.length, 0),
  findings: rows.reduce((n, row) => n + row.findings.length, 0),
  unverified: rows.reduce((n, row) => n + row.unverified.length, 0),
  checks: Object.fromEntries(CHECK_KEYS.map(key => [key, rows.reduce((n, row) => n + row.checks[key], 0)])),
  checkTotal: rows.reduce((n, row) => n + row.checkTotal, 0),
  pcbDiffFindings: rows.reduce((n, row) => n + row.netlistDiff.reduce((m, diff) => m + (diff.findings || 0), 0), 0),
  pcbDiffSkippedMechanical: rows.reduce((n, row) => n + row.netlistDiff.reduce((m, diff) => m + diff.skippedMechanical.length, 0), 0),
};

const summary = {
  generatedAt: new Date().toISOString(),
  method: '同一套 12 条确定性规则（README 默认全集），没有关规则、没有用 reviewScope 缩小范围；每块板只声明图纸/作者能证明的轨。',
  caveat: 'findings 只统计 12 条规则命中的电气缺陷。三块第三方板这轮分别只有 1 / 2 / 3 个器件命中电气 profile（CH224K 因 VDD 未声明成电源轨而是 0 次检查），它们的 0 命中只在这些已建模器件上算证据，不构成整板误报率；可引用的口径是「在已建模器件上跑完的确定性检查次数里 0 误报」。',
  source: { registry: boardsPath, note: '每行都由对应报告重算；报告缺失时脚本报错，不做兜底。' },
  totals,
  rows,
};

if (printOnly) {
  console.log('| 板 | 器件 | 审查 | 已建模 | 命中 findings | 待确认 | 原理图 DRC | PCB DRC | 网表差异 | 结论 |');
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  for (const row of rows) {
    const drcPcb = row.drcPcb.map(pcb => `${pcb.state}，${pcb.totalCount ?? '-'}`).join('；') || '-';
    const diff = row.netlistDiff.map(item => item.status === 'PASSED'
      ? `PASSED（${item.comparedPins} 引脚）`
      : `${item.status}（${item.findings ?? 0} 条差异${item.skippedMechanical.length ? `，跳过 ${item.skippedMechanical.map(s => `${s.designator}×${s.instances}`).join('/')}` : ''}）`).join('；') || '-';
    console.log(`| ${row.board} | ${row.components} | ${row.reviewed} | ${row.modelled.length} | **${row.findings.length}** | ${row.unverified.length} | ${row.drcSchematic.violations} 条 / ${row.drcSchematic.items} 图元 | ${drcPcb} | ${diff} | ${row.status} |`);
  }
  console.log(`| **合计** | **${totals.components}** | **${totals.reviewed}** | **${totals.modelled}** | **${totals.findings}** | **${totals.unverified}** | — | — | — | — |`);
  console.log(`\n确定性检查合计 ${totals.checkTotal} 次，PCB 网表差异合计 ${totals.pcbDiffFindings} 条，跳过机械重复位号 ${totals.pcbDiffSkippedMechanical} 个位号。`);
  process.exit(0);
}

if (checkOnly) {
  const existing = readJson(outPath, '现有 summary.json');
  const strip = value => JSON.parse(JSON.stringify(value, (key, item) => key === 'generatedAt' ? undefined : item));
  const a = JSON.stringify(strip(existing));
  const b = JSON.stringify(strip(summary));
  if (a !== b) {
    console.error('[p2-summary] 现有 summary.json 与报告重算结果不一致，请重新生成并核对差异。');
    process.exit(1);
  }
  console.log('[p2-summary] 现有 summary.json 与报告重算结果一致。');
  process.exit(0);
}

mkdirSync(dirname(resolve(outPath)), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
console.log(`[p2-summary] 已写入 ${outPath}：${totals.boards} 块板 / ${totals.components} 器件 / ${totals.modelled} 已建模 / ${totals.findings} 命中 / ${totals.checkTotal} 次检查 / PCB 差异 ${totals.pcbDiffFindings} 条。`);