#!/usr/bin/env node
// 独立交付批次的**只读**核验：完整性（SHA-256/字节数）+ 现有检测路径能覆盖到哪一例。
//
// 用法：
//   node scripts/verify-samples.mjs <交付目录> [--out <输出目录>]
//
// 交付目录约定（外部 Codex 的 validation delivery）：
//   <root>/MANIFEST.md                    批次总索引（人工阅读）
//   <root>/<entry>/manifest.json          该条目的文件哈希清单（不含自身）
//   <root>/<entry>/config.json            审查配置（rails / reviewScope / 可选 rules）
//   <root>/<entry>/expected.json          独立作者写下的缺陷位置（location-only）
//   <root>/<entry>/input/*.netlist.json   原理图 / PCB 网表导出
//   <root>/<entry>/input/*.drc.json       原生 DRC 报告
//
// 本脚本不复制、不改写、不生成任何样例；只读文件并输出核验结论。
// 判定口径：integrity = 清单内每个文件的 SHA-256 与字节数都一致；
// detection = 当前仓库的确定性路径（9 条规则 + 原理图/PCB 网表一致性 + 原生 DRC 透传）
// 是否在**声明位置**上报出问题。missed 不自动等于样例有问题，也不自动等于代码有问题，
// 只表示"这条路径当前覆盖不到"，需人工判断是要补通用能力还是接受为已知边界。

import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { auditNetlist, SUPPORTED_RULES } from '../src/audit.mjs';
import { diffNetlists } from '../src/pcb-diff.mjs';

const args = process.argv.slice(2);
const root = args.find(a => !a.startsWith('--'));
if (!root) { console.error('usage: node scripts/verify-samples.mjs <deliveryRoot> [--out <dir>]'); process.exit(1); }
const outIndex = args.indexOf('--out');
const outDir = resolve(outIndex >= 0 ? args[outIndex + 1] : 'out/samples-verify');

const listed = dir => {
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) return null;
  return JSON.parse(readFileSync(manifestPath, 'utf8'));
};
const walk = (dir, prefix = '') => readdirSync(dir, { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]);
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function verifyIntegrity(dir, manifest) {
  const problems = [];
  const seen = new Set();
  for (const item of manifest.files ?? []) {
    seen.add(item.path);
    const path = join(dir, item.path);
    if (!existsSync(path)) { problems.push(`missing ${item.path}`); continue; }
    const buf = readFileSync(path);
    if (buf.length !== item.bytes) problems.push(`bytes ${item.path}: ${buf.length} != ${item.bytes}`);
    const sha = sha256(buf);
    if (sha !== item.sha256) problems.push(`sha256 ${item.path}`);
  }
  for (const extra of walk(dir)) {
    if (extra === 'manifest.json' || seen.has(extra)) continue;
    problems.push(`unlisted file ${extra}`);
  }
  return problems;
}

// 声明位置形如 "IC501.12"；规则 finding 用 component/pin，总线类 finding 只有 message。
function matchesDeclared(finding, declared) {
  const [component, pin] = String(declared.where ?? '').split('.');
  if (!component) return false;
  if (finding.component === component && (!pin || finding.pin === pin)) return true;
  const text = `${finding.message ?? ''} ${finding.signalNet ?? ''} ${(finding.components ?? []).join(' ')}`;
  return text.includes(component);
}

const entries = readdirSync(root, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(join(root, entry.name, 'manifest.json')))
  .map(entry => entry.name)
  .sort();

const results = [];
let integrityFailures = 0;
for (const name of entries) {
  const dir = join(root, name);
  const manifest = listed(dir);
  const problems = verifyIntegrity(dir, manifest);
  const caseId = manifest.caseId ?? name;
  const record = {
    entry: name, caseId, files: (manifest.files ?? []).length, bytes: (manifest.files ?? []).reduce((sum, item) => sum + item.bytes, 0),
    integrity: problems.length ? 'FAILED' : 'PASSED', problems,
  };
  if (problems.length) integrityFailures += 1;

  const configPath = join(dir, 'config.json');
  const expectedPath = join(dir, 'expected.json');
  // 同一目录里同时有 baseline/final/reopened 三份导出；检测要针对"交付后的最终状态"，
  // 所以优先 final，其次 reopened，最后才 baseline（baseline 是改动前，不能用来判断缺陷）。
  const pickInput = suffix => {
    if (!existsSync(join(dir, 'input'))) return null;
    const files = walk(join(dir, 'input')).filter(p => p.endsWith(suffix));
    for (const stage of ['final.', 'reopened.', 'baseline.']) {
      const hit = files.find(p => p.includes(stage));
      if (hit) return hit;
    }
    return files[0] ?? null;
  };
  const schematic = pickInput('.schematic.netlist.json');

  if (existsSync(configPath) && schematic) {
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.rules = config.rules ?? SUPPORTED_RULES;
    const report = auditNetlist(readFileSync(join(dir, 'input', schematic), 'utf8'), config);
    record.rules = config.rules.length;
    record.audit = { status: report.status, findings: report.findings.map(f => `${f.rule} ${f.component ?? ''}.${f.pin ?? ''}`), unverified: (report.unverified ?? []).map(u => u.code) };
    const declared = existsSync(expectedPath) ? (JSON.parse(readFileSync(expectedPath, 'utf8')).defects ?? []) : [];
    record.declared = declared.map(d => d.where);
    record.ruleDetection = declared.map(d => ({ where: d.where, detected: report.findings.some(f => matchesDeclared(f, d)) }));
  }

  const pcbSchematic = pickInput('.pcb.netlist.json');
  if (pcbSchematic) {
    const diff = diffNetlists(readFileSync(join(dir, 'input', schematic), 'utf8'), readFileSync(join(dir, 'input', pcbSchematic), 'utf8'));
    record.netlistConsistency = { status: diff.status, findings: diff.findings.map(f => `${f.rule} ${f.component}.${f.pin} ${f.schematicNet ?? ''}->${f.pcbNet ?? ''}`) };
  }

  const drcFiles = existsSync(join(dir, 'input')) ? walk(join(dir, 'input')).filter(p => p.endsWith('.pcb.drc.json')) : [];
  if (drcFiles.length) {
    record.pcbDrc = drcFiles.map(p => {
      const drc = JSON.parse(readFileSync(join(dir, 'input', p), 'utf8'));
      return { file: p, totalCount: drc.totalCount, types: [...new Set((drc.violations ?? []).map(v => v.errorType))] };
    });
  }
  results.push(record);
}

mkdirSync(outDir, { recursive: true });
const summary = { generatedAt: new Date().toISOString(), root, entries: results, integrityFailures };
writeFileSync(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

console.log(`交付目录：${root}`);
console.log(`条目：${results.length}，完整性失败：${integrityFailures}`);
for (const r of results) {
  const parts = [`${r.caseId}`.padEnd(20), `files=${r.files}`.padEnd(10), `integrity=${r.integrity}`];
  if (r.audit) parts.push(`audit=${r.audit.status}/${r.audit.findings.length}`);
  if (r.ruleDetection?.length) parts.push(`rule-hit=${r.ruleDetection.filter(d => d.detected).length}/${r.ruleDetection.length}`);
  if (r.netlistConsistency) parts.push(`netlist=${r.netlistConsistency.status}/${r.netlistConsistency.findings.length}`);
  if (r.pcbDrc) parts.push(`pcbDrc=${r.pcbDrc.map(d => d.totalCount).join('/')}`);
  console.log(parts.join('  '));
}
for (const r of results) {
  if (r.problems.length) console.log(`\n${r.caseId} 完整性问题：\n  ${r.problems.join('\n  ')}`);
  for (const d of r.ruleDetection ?? []) console.log(`${r.caseId} 声明位置 ${d.where}：${d.detected ? '已被规则命中' : '规则未命中'}`);
  for (const f of r.netlistConsistency?.findings ?? []) console.log(`${r.caseId} 网表差异：${f}`);
}
console.log(`\n结论文件：${join(outDir, 'summary.json')}`);
process.exitCode = integrityFailures ? 1 : 0;