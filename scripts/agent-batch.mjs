/**
 * agent-batch.mjs —— 批量审查一块目录/清单里的多个嘉立创EDA工程，输出机读汇总。
 *
 * 用法：
 *   node scripts/agent-batch.mjs <manifest.json> [--out out/batch] [--dry-run]
 *
 * manifest 形如：
 *   {
 *     "projects": [
 *       { "label": "demo", "project": "docs/demo/before-project/xxx.eprj3", "config": "configs/demo.config.json" },
 *       { "label": "intercom", "project": "samples/real-projects/intercom/嘉立创工程.eprj3", "config": "configs/intercom.config.json" }
 *     ]
 *   }
 * 相对路径按 manifest 所在目录解析；不写回任何工程，只调用 review-project。
 *
 * 退出码：0 全过 / 2 有发现 / 3 需人工 / 4 有工程执行失败（与 src/batch.mjs 一致）。
 * --dry-run 只列将要审查的工程、不启动 EDA，退出 0，便于无 EDA 的机器先验证清单。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { aggregateBatch, exitCodeText, summarizeReview } from '../src/batch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

const rawArgs = process.argv.slice(2);
const flags = new Set(rawArgs.filter(arg => arg.startsWith('--')));
const positional = rawArgs.filter(arg => !arg.startsWith('--'));
const manifestArg = positional[0];
if (!manifestArg) {
  console.error('usage: node scripts/agent-batch.mjs <manifest.json> [--out out/batch] [--dry-run]');
  process.exit(1);
}
const outIndex = rawArgs.indexOf('--out');
const outDir = path.resolve(repoRoot, outIndex >= 0 ? rawArgs[outIndex + 1] || 'out/batch' : 'out/batch');
const dryRun = flags.has('--dry-run');

function fail(message) {
  console.error(`[agent-batch] ${message}`);
  process.exit(4);
}

const manifestPath = path.resolve(process.cwd(), manifestArg);
if (!fs.existsSync(manifestPath)) fail(`manifest 不存在：${manifestPath}`);
let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (error) {
  fail(`manifest 不是合法 JSON：${error.message}`);
}
const entries = Array.isArray(manifest?.projects) ? manifest.projects : [];
if (!entries.length) fail('manifest.projects 为空，没有可审查的工程');

const manifestDir = path.dirname(manifestPath);
function resolvePath(value) {
  // 清单里的相对路径按仓库根目录解析（脚本也从仓库根跑），避免「清单放在 configs/ 下」
  // 造成 docs/... 被拼成 configs/docs/... 的歧义。
  if (path.isAbsolute(value)) return value;
  if (fs.existsSync(path.resolve(manifestDir, value))) return path.resolve(manifestDir, value);
  return path.resolve(repoRoot, value);
}

const planned = [];
const problems = [];
entries.forEach((entry, index) => {
  const label = entry?.label || `project-${index + 1}`;
  if (!entry?.project) { problems.push(`${label}: 缺 project 字段`); return; }
  if (!entry?.config) { problems.push(`${label}: 缺 config 字段`); return; }
  const project = resolvePath(entry.project);
  const config = resolvePath(entry.config);
  if (!fs.existsSync(project)) problems.push(`${label}: 工程不存在 ${project}`);
  if (!fs.existsSync(config)) problems.push(`${label}: 配置不存在 ${config}`);
  planned.push({ label, project, config });
});
if (problems.length) fail(`清单有问题：\n- ${problems.join('\n- ')}`);

if (dryRun) {
  console.log(`[agent-batch] dry-run：将审查 ${planned.length} 块工程（未启动 EDA）`);
  for (const item of planned) console.log(`  - ${item.label}: ${item.project} | ${item.config}`);
  process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });
const rows = [];
for (const item of planned) {
  const boardOut = path.join(outDir, item.label.replace(/[^\w.-]+/g, '_'));
  fs.mkdirSync(boardOut, { recursive: true });
  console.log(`[agent-batch] 审查 ${item.label}: ${item.project}`);
  const run = spawnSync(process.execPath, [
    path.join(repoRoot, 'scripts', 'review-project.mjs'), item.project, item.config, boardOut,
  ], { cwd: repoRoot, stdio: ['ignore', 'inherit', 'inherit'] });

  const reviewFile = path.join(boardOut, `${path.basename(item.project).replace(/\.eprj3$/i, '')}.review.json`);
  const row = { label: item.label, project: item.project, config: item.config, exitCode: run.status, outDir: boardOut };
  if (run.error) {
    Object.assign(row, { error: run.error.message, findings: 0, unverified: 0, proposals: 0, pcbFindings: 0, status: 'ERROR' });
  } else if (!fs.existsSync(reviewFile)) {
    Object.assign(row, { error: `review-project 退出 ${run.status}，但没有生成 ${path.basename(reviewFile)}`, findings: 0, unverified: 0, proposals: 0, pcbFindings: 0, status: 'ERROR' });
  } else {
    const review = JSON.parse(fs.readFileSync(reviewFile, 'utf8'));
    Object.assign(row, summarizeReview(review));
  }
  if (!row.error && run.status !== 0 && run.status !== 2 && run.status !== 3) {
    row.error = `review-project 退出 ${run.status}`;
  }
  rows.push(row);
  console.log(`[agent-batch] ${item.label}: 退出 ${run.status}，发现 ${row.findings}，待确认 ${row.unverified}${row.error ? `，错误：${row.error}` : ''}`);
}

const summary = aggregateBatch(rows);
fs.writeFileSync(path.join(outDir, 'batch.json'), `${JSON.stringify(summary, null, 2)}\n`);
const lines = [
  '# 批量审查汇总',
  '',
  `- 生成时间：${summary.generatedAt}`,
  `- 工程数：${summary.totals.projects}（通过 ${summary.totals.passed} / 有发现 ${summary.totals.withFindings} / 需人工 ${summary.totals.needsReview} / 失败 ${summary.totals.failed}）`,
  `- 汇总发现：${summary.totals.findings} 条；待确认：${summary.totals.unverified} 条；PCB 网表差异：${summary.totals.pcbFindings} 条`,
  `- 退出码：${summary.exitCode}（${exitCodeText(summary.exitCode)}）`,
  '',
  '| 工程 | 审查状态 | 电气发现 | 待确认 | 可自动修提案 | PCB 差异 | 结论 | 退出码 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ...summary.rows.map(row => `| ${row.label} | \`${row.status}\`${row.error ? '（执行失败）' : ''} | ${row.findings} | ${row.unverified} | ${row.proposals} | ${row.pcbFindings} | ${row.verdict} | ${row.exitCode} |`),
  '',
];
fs.writeFileSync(path.join(outDir, 'batch.md'), lines.join('\n'));
console.log(`[agent-batch] 退出码 ${summary.exitCode}（${exitCodeText(summary.exitCode)}）`);
console.log(`[agent-batch] 汇总：${path.join(outDir, 'batch.json')} / ${path.join(outDir, 'batch.md')}`);
process.exitCode = summary.exitCode;