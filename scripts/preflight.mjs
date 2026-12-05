#!/usr/bin/env node
// 外场测试前置自检：在**另一台电脑**上跑 agent 之前，先把环境一次看清。
//
//   node scripts/preflight.mjs                                    # 只看环境
//   node scripts/preflight.mjs --project "<工程>.eprj3" --config <config>.json --out out/agent-run/field-01
//   node scripts/preflight.mjs ... --json                         # 机器可读，方便把结果贴回来
//
// 只读检查 + 在 out 目录写一个临时探针文件后删除；不启动嘉立创EDA、不改任何工程。
// 退出码：0 全部通过（可有 warn）/ 1 有 fail。

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const argv = process.argv.slice(2);
const argOf = name => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
};
const asJson = argv.includes('--json');
const checks = [];
const add = (id, status, detail) => checks.push({ id, status, detail });

// 1. Node
{
  const major = Number(process.versions.node.split('.')[0]);
  add('node', major >= 22 ? 'pass' : 'fail', `Node ${process.version}（要求 >= 22）`);
}

// 2. 仓库文件
{
  const required = [
    'package.json',
    'src/audit.mjs',
    'src/agent-loop.mjs',
    'src/eda-write.mjs',
    'scripts/agent-run.mjs',
    'scripts/review-project.mjs',
    'scripts/model-review.mjs',
  ];
  const missing = required.filter(file => !existsSync(resolve(root, file)));
  add('repo', missing.length === 0 ? 'pass' : 'fail', missing.length ? `缺少 ${missing.join('、')}` : '核心文件齐全');
}

// 3. 工作区版本（便于对齐双方跑的同一份代码）
let head = null;
{
  try {
    head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10000 }).trim();
    const dirty = execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8', timeout: 10000 }).trim();
    add('git', 'pass', `HEAD ${head}${dirty ? '（工作区有未提交改动，双方结果可能不可比）' : '（干净）'}`);
  } catch (error) {
    add('git', 'warn', `读不到 git 版本：${String(error?.message || error).slice(0, 120)}`);
  }
}

// 4. 嘉立创EDA CLI
let edaVersion = null;
{
  const cli = process.env.LCEDA_CLI || process.env.LCEDA_PRO_EXE || 'C:/Program Files/lceda-pro/lceda-pro.exe';
  if (!existsSync(cli)) {
    add('eda-cli', 'fail', `找不到 CLI：${cli}（装嘉立创EDA专业版，或用 LCEDA_CLI 指定 lceda-pro.exe）`);
  } else {
    if (process.platform === 'win32') {
      try {
        edaVersion = execFileSync(
          'powershell',
          ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${cli.replace(/'/g, "''")}').VersionInfo.ProductVersion`],
          { encoding: 'utf8', timeout: 20000 },
        ).trim();
      } catch { /* 版本读不到不算失败 */ }
    }
    add('eda-cli', 'pass', `${cli}${edaVersion ? `（版本 ${edaVersion}）` : '（版本未读到）'}`);
  }
}

// 5. 工程副本（可选）
{
  const project = argOf('--project');
  if (project) {
    const abs = resolve(project);
    if (!existsSync(abs)) {
      add('project', 'fail', `工程不存在：${abs}`);
    } else {
      const stat = statSync(abs);
      let hash = null;
      let files = 0;
      let bytes = 0;
      try {
        if (stat.isDirectory()) {
          const list = [];
          const walk = dirPath => {
            for (const name of readdirSync(dirPath).sort()) {
              const full = join(dirPath, name);
              const entry = statSync(full);
              if (entry.isDirectory()) walk(full);
              else {
                const rel = full.slice(abs.length + 1).replace(/\\/g, '/');
                list.push(`${rel}\0${entry.size}\0${Math.round(entry.mtimeMs)}`);
                files += 1;
                bytes += entry.size;
              }
            }
          };
          walk(abs);
          hash = createHash('sha256').update(list.sort().join('\n')).digest('hex');
        } else {
          hash = createHash('sha256').update(readFileSync(abs)).digest('hex');
          files = 1;
          bytes = stat.size;
        }
      } catch (error) {
        add('project', 'warn', `读工程清单失败：${String(error?.message || error).slice(0, 120)}`);
      }
      if (hash) add('project', 'pass', `${abs}（${files} 个文件，${bytes} 字节，清单 SHA-256 ${hash}）`);
    }
  } else {
    add('project', 'warn', '未传 --project：正式跑之前建议指定工程，记录清单哈希用于事后对账');
  }
}

// 6. 审查配置（可选）
{
  const config = argOf('--config');
  if (config) {
    const abs = resolve(config);
    if (!existsSync(abs)) add('config', 'fail', `配置不存在：${abs}`);
    else {
      try {
        const parsed = JSON.parse(readFileSync(abs, 'utf8'));
        const rules = Array.isArray(parsed.rules) ? parsed.rules.length : null;
        add('config', 'pass', `${abs}（合法 JSON${rules == null ? '' : `，${rules} 条规则`}）`);
      } catch (error) {
        add('config', 'fail', `${abs} 不是合法 JSON：${String(error?.message || error).slice(0, 120)}`);
      }
    }
  }
}

// 7. 输出目录可写 + 磁盘余量
{
  const outDir = resolve(argOf('--out') || join(root, 'out', 'preflight'));
  try {
    mkdirSync(outDir, { recursive: true });
    const probe = join(outDir, '.preflight-probe');
    writeFileSync(probe, String(Date.now()));
    rmSync(probe, { force: true });
    let freeGb = null;
    try {
      const fsStat = statfsSync(outDir);
      freeGb = (Number(fsStat.bavail) * Number(fsStat.bsize)) / 1024 ** 3;
    } catch { /* 某些文件系统不支持 statfs */ }
    const disk = freeGb == null ? '磁盘余量未读到' : `磁盘余量 ${freeGb.toFixed(1)} GB`;
    add('out-dir', freeGb != null && freeGb < 2 ? 'warn' : 'pass', `${outDir} 可写；${disk}`);
  } catch (error) {
    add('out-dir', 'fail', `${outDir} 不可写：${String(error?.message || error).slice(0, 120)}`);
  }
}

// 8. 没有设置任何 key 也能跑（模型层可选提示，不算失败）
{
  const keys = ['ARK_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'CUSTOM_API_KEY', 'RELAY_API_KEY'].filter(name => process.env[name]);
  add('model-keys', 'pass', keys.length ? `已配置：${keys.join('、')}` : '未配置任何模型 key（确定性审查与自动修复不需要；模型解释层才需要）');
}

const failed = checks.filter(check => check.status === 'fail');
const report = {
  ok: failed.length === 0,
  generatedAt: new Date().toISOString(),
  env: { node: process.version, platform: `${process.platform} ${process.arch}`, head, edaVersion },
  checks,
};
if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  for (const check of checks) console.log(`[${check.status}] ${check.id}: ${check.detail}`);
  console.log(report.ok ? '\n前置检查通过。可以按 docs/integration/field-test.md 跑第一块板。' : `\n${failed.length} 项失败，先修完再跑。`);
}
process.exitCode = report.ok ? 0 : 1;