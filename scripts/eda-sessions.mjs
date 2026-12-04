#!/usr/bin/env node
// 列出/清理嘉立创EDA专业版 CLI 的僵尸渲染槽。
//
//   node scripts/eda-sessions.mjs            # 只检查并打印
//   node scripts/eda-sessions.mjs --clean    # 关掉僵尸会话（CLI 打开、alive、无工程）
//   node scripts/eda-sessions.mjs --json     # 附带原始 session list 输出
//
// 退出码：0 已检查（无论是否有僵尸）；1 CLI 不可用或调用失败。

import { execFileSync } from 'node:child_process';
import { parseSessionEnvelope, describeSessions, cleanupStaleSessions } from '../src/eda-sessions.mjs';

const CLI = process.env.LCEDA_PRO_EXE || 'C:\\Program Files\\lceda-pro\\lceda-pro.exe';
const args = process.argv.slice(2);
const clean = args.includes('--clean');
const wantJson = args.includes('--json');

function callCli(cliArgs) {
  const stdout = execFileSync(CLI, cliArgs, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return parseSessionEnvelope(stdout);
}

let sessions;
try {
  sessions = callCli(['session', 'list']);
} catch (error) {
  console.error(`[eda-sessions] 无法访问 EDA CLI（${CLI}）：${error.message}`);
  process.exit(1);
}

if (wantJson) console.log(JSON.stringify(sessions, null, 2));

if (!clean) {
  console.log(`[eda-sessions] ${describeSessions(sessions).message}`);
  process.exit(0);
}

const { closed, message } = cleanupStaleSessions(sessions, {
  close: sessionId => callCli(['session', 'abort', '--session', sessionId]),
});
console.log(`[eda-sessions] ${message}`);
if (closed.length) console.log(`[eda-sessions] 已关闭 ${closed.length} 个僵尸会话：${closed.join(', ')}`);
process.exit(0);