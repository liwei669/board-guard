#!/usr/bin/env node
// 默认只打摘要。完整证据和工程均须显式选择；绝不追随联接或复制凭据文件。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, lstatSync, copyFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { privateSummary } from '../src/report-summary.mjs';
import { contains, sha256 } from '../src/project-snapshot.mjs';
const args = process.argv.slice(2);
async function main() {
  if (args.includes('--help')) { console.log('node scripts/collect-report.mjs <run-directory> [--out out/reports] [--full-evidence] [--include-project]'); return; }
  let source; let output; let full = false; let project = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out') { output = args[++i]; if (!output || output.startsWith('--')) throw new Error('--out 缺少目录'); }
    else if (args[i] === '--full-evidence') full = true;
    else if (args[i] === '--include-project') project = true;
    else if (args[i].startsWith('-') || source) throw new Error(`不支持的参数：${args[i]}`);
    else source = args[i];
  }
  if (!source) throw new Error('缺少运行输出目录');
  if (project && !full) throw new Error('--include-project 必须同时显式指定 --full-evidence');
  source = resolve(source); output = resolve(output || join(source, 'reports'));
  if (!lstatSync(source).isDirectory() || lstatSync(source).isSymbolicLink()) throw new Error('运行来源必须为真实目录');
  const read = name => { const file = join(source, name); if (!existsSync(file) || lstatSync(file).isSymbolicLink() || lstatSync(file).size > 64 * 1024 * 1024) return null;
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
  const reviewNames = readdirSync(source).filter(n => n.endsWith('.review.json'));
  const data = privateSummary({ run: read('agent-run.json'), diagnosis: read('diagnosis.json'), reviews: reviewNames.map(read).filter(Boolean) });
  const stamp = new Date().toISOString().replace(/[^0-9]/g, '');
  // 对外目录名不带原工程/运行目录名称。
  const bundle = join(output, `boardguard-report-${stamp}`); mkdirSync(bundle, { recursive: true });
  writeFileSync(join(bundle, 'report.json'), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  const notice = full ? '本包另外包含显式选择的完整证据，可能暴露设计连接和路径，请自行检查后分享。' : '需要复算时另行显式导出完整证据。';
  writeFileSync(join(bundle, 'REPORT.md'), ['# BoardGuard 运行摘要', '', notice, '', '```json', JSON.stringify(data, null, 2), '```', ''].join('\n'), 'utf8');
  if (full) {
    const skip = name => /^(?:\.git|\.credentials(?:\..*)?|\.env(?:\..*)?|.*(?:secret|token|credential).*|\.run.lock|reports)$/i.test(name)
      || !project && ['project', 'snapshots'].includes(name);
    const walk = dir => {
      for (const name of readdirSync(dir).sort()) {
        if (skip(name)) continue;
        const file = join(dir, name); const stat = lstatSync(file);
        if (stat.isSymbolicLink() || contains(output, file)) continue;
        if (stat.isDirectory()) walk(file);
        else if (stat.isFile()) {
          const target = join(bundle, 'evidence', relative(source, file)); mkdirSync(dirname(target), { recursive: true }); copyFileSync(file, target);
        }
      }
    }; walk(source);
  }
  const files = [];
  const inventory = dir => { for (const name of readdirSync(dir).sort()) { const file = join(dir, name); const stat = lstatSync(file);
    if (stat.isDirectory()) inventory(file); else files.push({ path: relative(bundle, file).replaceAll('\\', '/'), bytes: stat.size, sha256: sha256(readFileSync(file)) }); } };
  inventory(bundle); writeFileSync(join(bundle, 'files.json'), `${JSON.stringify(files, null, 2)}\n`, 'utf8');
  let zip = null;
  if (process.platform === 'win32') {
    const zipTarget = `${bundle}.zip`;
    for (const shell of ['pwsh', 'powershell']) {
      try { execFileSync(shell, ['-NoProfile', '-Command', `Compress-Archive -LiteralPath '${bundle.replaceAll("'", "''")}' -DestinationPath '${zipTarget.replaceAll("'", "''")}' -Force -ErrorAction Stop`], { windowsHide: true, timeout: 120000, stdio: 'ignore' }); zip = zipTarget; break; } catch { /* 继续尝试本机另一 PowerShell */ }
    }
  }
  console.log(JSON.stringify({ bundleDir: bundle, zip, zipSha256: zip ? sha256(readFileSync(zip)) : null, files: files.length + 1,
    fullEvidence: full, includedProject: project }, null, 2));
}
try { await main(); } catch (error) { console.error(`[collect-report] ${error.message}`); process.exitCode = 1; }
