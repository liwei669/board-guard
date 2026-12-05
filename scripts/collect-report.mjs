#!/usr/bin/env node
// 把一次跑完的结果打包成可回传的报告（默认不含工程副本，保护对方设计）。
//
//   node scripts/collect-report.mjs out/agent-run/field-01
//   node scripts/collect-report.mjs out/agent-run/field-01 --out out/reports
//   node scripts/collect-report.mjs out/agent-run/field-01 --include-project    # 对方明确同意才用
//
// 产出：<out>/boardguard-report-<名字>-<时间>/（REPORT.md + report.json + 结果文件）
//       以及同名 .zip（本机有 PowerShell 时）。终端最后打印 zip 路径、大小、SHA-256。
// 回传时只发这个 zip；工程副本 project/ 与快照 snapshots/ 默认排除。

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

const argv = process.argv.slice(2);
const argOf = name => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
};
const sourceArg = argv.find(arg => !arg.startsWith('-') && argv[argv.indexOf(arg) - 1] !== '--out');
if (!sourceArg) {
  console.error('usage: node scripts/collect-report.mjs <运行输出目录> [--out out/reports] [--include-project]');
  process.exit(1);
}
const sourceDir = resolve(sourceArg);
if (!existsSync(sourceDir) || !statSync(sourceDir).isDirectory()) {
  console.error(`不是一个目录：${sourceDir}`);
  process.exit(1);
}

const includeProject = argv.includes('--include-project');
const outRoot = resolve(argOf('--out') || join(sourceDir, 'reports'));
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
const bundleName = `boardguard-report-${basename(sourceDir)}-${stamp}`;
const bundleDir = join(outRoot, bundleName);

const skipDirs = new Set(['reports']);
if (!includeProject) {
  skipDirs.add('project');
  skipDirs.add('snapshots');
}

function walk(dirPath, base = dirPath, list = []) {
  for (const name of readdirSync(dirPath).sort()) {
    const full = join(dirPath, name);
    const entry = statSync(full);
    if (entry.isDirectory()) {
      if (skipDirs.has(name)) continue;
      walk(full, base, list);
    } else {
      list.push({ full, rel: relative(base, full).replace(/\\/g, '/'), bytes: entry.size });
    }
  }
  return list;
}

const files = walk(sourceDir)
  .filter(file => /\.(json|md|txt|log|csv)$/i.test(file.rel))
  .sort((a, b) => a.rel.localeCompare(b.rel));

mkdirSync(bundleDir, { recursive: true });
const copied = [];
for (const file of files) {
  const target = join(bundleDir, file.rel);
  mkdirSync(join(target, '..'), { recursive: true });
  copyFileSync(file.full, target);
  copied.push({
    path: file.rel,
    bytes: file.bytes,
    sha256: createHash('sha256').update(readFileSync(file.full)).digest('hex'),
  });
}

// 从常见产物里抽出人看的摘要
const readJson = rel => {
  const full = join(sourceDir, rel);
  if (!existsSync(full)) return null;
  try { return JSON.parse(readFileSync(full, 'utf8')); } catch { return null; }
};
const run = readJson('agent-run.json');
const preflightCandidates = files.filter(file => /preflight.*\.json$/i.test(file.rel));
const preflight = preflightCandidates.length ? readJson(preflightCandidates[0].rel) : null;
const reviewCandidates = files.filter(file => /\.review\.json$/i.test(file.rel));
const reviews = reviewCandidates.map(file => {
  const data = readJson(file.rel);
  return {
    path: file.rel,
    status: data?.status ?? null,
    findings: Array.isArray(data?.findings) ? data.findings.length : null,
    unverified: Array.isArray(data?.unverified) ? data.unverified.length : null,
  };
});

let head = null;
try { head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10000 }).trim(); } catch { /* 不在仓库里 */ }

const gateSummary = (run?.steps || []).map(step => ({
  index: step.index,
  finding: step.candidate?.finding?.rule ?? null,
  accepted: Boolean(step.accepted),
  gatesOk: step.gate?.checks ? Object.values(step.gate.checks).every(check => check?.ok) : null,
}));

const summary = {
  generatedAt: new Date().toISOString(),
  sourceDir,
  env: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    head,
    edaVersion: preflight?.env?.edaVersion ?? null,
  },
  preflight: preflight ? { ok: preflight.ok, checks: preflight.checks || [] } : null,
  run: run ? {
    stopReason: run.stopReason,
    exitCode: run.exitCode,
    maxSteps: run.maxSteps,
    stepsTaken: run.autonomy?.stepsTaken ?? run.steps?.length ?? 0,
    stepsAccepted: run.autonomy?.stepsAccepted ?? (run.steps || []).filter(step => step.accepted).length,
    initialFindings: run.initial?.findings ?? null,
    finalFindings: run.final?.findings ?? null,
    originalUnchanged: run.originalUnchanged ?? null,
    gates: gateSummary,
  } : null,
  reviews,
  files: copied,
  excluded: [...skipDirs].filter(name => name !== 'reports'),
};

writeFileSync(join(bundleDir, 'report.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

const lines = [
  '# BoardGuard 运行报告',
  '',
  `- 生成时间：${summary.generatedAt}`,
  `- 来源目录：\`${sourceDir}\``,
  `- 代码版本（HEAD）：${head || '未记录'}`,
  `- 环境：Node ${process.version}，${process.platform} ${process.arch}${preflight?.env?.edaVersion ? `，嘉立创EDA ${preflight.env.edaVersion}` : ''}`,
  '',
];
if (preflight) {
  lines.push('## 前置检查', '', `- 总体：${preflight.ok ? '通过' : '有失败项'}`, '');
  for (const check of preflight.checks || []) lines.push(`- [${check.status}] ${check.id}：${check.detail}`);
  lines.push('');
}
if (run) {
  lines.push(
    '## 自动修复结果',
    '',
    `- 停止原因：\`${run.stopReason}\`，退出码 **${run.exitCode}**`,
    `- 步数：尝试 ${summary.run.stepsTaken}，保留 ${summary.run.stepsAccepted}（上限 ${run.maxSteps}）`,
    `- 发现数：${summary.run.initialFindings} → ${summary.run.finalFindings}`,
    `- 原工程未被修改：${summary.run.originalUnchanged}`,
    '',
    '| 步 | 规则 | 是否保留 | 六项闸门 |',
    '|---|---|---|---|',
    ...summary.run.gates.map(gate => `| ${gate.index} | ${gate.finding ?? '?'} | ${gate.accepted ? '保留' : '回滚'} | ${gate.gatesOk == null ? '?' : gate.gatesOk ? '全过' : '有不过'} |`),
    '',
  );
}
if (reviews.length) {
  lines.push('## 只读审查', '', '| 文件 | 结论 | 发现 | 待确认 |', '|---|---|---|---|', ...reviews.map(review => `| ${review.path} | ${review.status ?? '?'} | ${review.findings ?? '?'} | ${review.unverified ?? '?'} |`), '');
}
if (summary.excluded.length) {
  lines.push(`> 为保护设计内容，本包未包含：${summary.excluded.join('、')}（需要复算时再单独索要，并先征得对方同意）。`, '');
}
lines.push('## 文件清单', '', '| 文件 | 字节 | SHA-256 |', '|---|---|---|', ...copied.map(file => `| ${file.path} | ${file.bytes} | ${file.sha256.slice(0, 16)}… |`), '');
writeFileSync(join(bundleDir, 'REPORT.md'), `${lines.join('\n')}\n`, 'utf8');

// 打包（Windows 自带 PowerShell；其它平台保留目录）
let zipPath = null;
let zipSha256 = null;
try {
  zipPath = join(outRoot, `${bundleName}.zip`);
  execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${bundleDir.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`], { stdio: 'ignore', timeout: 120000 });
  zipSha256 = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
} catch {
  zipPath = null;
}

console.log(JSON.stringify({
  bundleDir,
  zip: zipPath,
  zipBytes: zipPath ? statSync(zipPath).size : null,
  zipSha256,
  files: copied.length,
  excluded: summary.excluded,
  tips: zipPath ? '把 zip 发回来即可；发不了文件就把 REPORT.md 全文贴回来。' : '没有 PowerShell，请把整个目录发回来。',
}, null, 2));