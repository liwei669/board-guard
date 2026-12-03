#!/usr/bin/env node
/**
 * erc-check.mjs —— 驱动本机嘉立创EDA专业版做真实原理图 DRC（电气规则检查）
 *
 * 用法：
 *   node scripts/erc-check.mjs <工程路径.eprj3> [输出文件.json]
 *
 * 依赖：
 *   - 已安装嘉立创EDA专业版 v4.1.70+（CLI 内置），默认路径
 *     C:/Program Files/lceda-pro/lceda-pro.exe，可用环境变量 LCEDA_CLI 覆盖
 *   - 仅 Windows 实测；其它平台把 LCEDA_CLI 指向对应可执行文件
 *
 * 行为：
 *   1. open --path <工程> --headless true，拿到 sessionId
 *   2. 等工程树就绪 → 枚举原理图图页 → 逐页 openDocument → activateDocument
 *      → waitForDocumentReady → waitForAllDocsConsistent
 *      → sch_Drc.check(true, false, true)
 *   3. 关闭自己创建的会话（--destroy），不触碰用户窗口
 *
 * 两个实测坑（本脚本已规避）：
 *   - open --path 返回后工程树并非立刻可用，需轮询等待，否则取不到当前工程
 *   - lazy 打开的标签页在 activateDocument 之前不会加载，直接等待会超时
 *
 * 说明：
 *   - 这是真实 DRC 结果，不是网表推断，也不能用格式校验代替
 *   - 退出码 0 表示取到了结果；1 表示执行失败（工程打不开、CLI 不可用等）
 */

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const CLI = process.env.LCEDA_CLI || 'C:/Program Files/lceda-pro/lceda-pro.exe';
const project = process.argv[2];
const outPath = process.argv[3];

if (!project) {
  console.error('usage: node scripts/erc-check.mjs <project.eprj3> [out.json]');
  process.exit(1);
}

const DRC_CODE = String.raw`
await eda.dmt_Project.waitForReady().catch(() => false);

let pagesInfo = [];
for (let i = 0; i < 60; i += 1) {
  pagesInfo = await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => []);
  if (Array.isArray(pagesInfo) && pagesInfo.length > 0) break;
  await new Promise((r) => setTimeout(r, 500));
}
if (!Array.isArray(pagesInfo) || pagesInfo.length === 0) {
  throw new Error('工程未绑定或工程内没有原理图图页（等待 30 秒）');
}

const out = [];
for (const pg of pagesInfo) {
  const item = { name: pg.name, page: pg.uuid };
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(pg.uuid);
    if (!tabId) throw new Error('openDocument 返回 undefined');
    item.tabId = tabId;
    await eda.dmt_EditorControl.activateDocument(tabId);
    item.ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
    if (!item.ready) throw new Error('文档在 60 秒内未就绪');
    await eda.sch_Document.waitForAllDocsConsistent().catch(() => {});
    item.violations = await eda.sch_Drc.check(true, false, true);
  } catch (e) {
    item.error = String(e);
  }
  out.push(item);
}

const info = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
return { project: info && info.friendlyName, uuid: info && info.uuid, pages: out };
`;

function callCli(args) {
  let stdout = '';
  try {
    stdout = execFileSync(CLI, args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    stdout = `${error.stdout || ''}`;
    if (!stdout.includes('{"ok"')) {
      throw new Error(`CLI 调用失败：${error.message}`);
    }
  }
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{"ok"'))
    .pop();
  if (!line) throw new Error(`CLI 未返回 JSON 信封：${stdout.slice(0, 400)}`);
  const envelope = JSON.parse(line);
  if (!envelope.ok) {
    throw new Error(`CLI 返回失败：${JSON.stringify(envelope.error)}`);
  }
  return envelope.value;
}

let sessionId = null;
let result;
try {
  // 同一工程若已有 CLI 会话存活，新会话拿不到文档激活权（activateDocument 返回 false）。
  // 只清理 origin=cli 且路径相同的会话，绝不触碰用户手动打开的窗口。
  const target = resolve(project).replace(/\\/g, '/').toLowerCase();
  const sessions = callCli(['session', 'list']);
  for (const s of sessions || []) {
    if (s.status !== 'alive' || s.origin !== 'cli' || !s.path) continue;
    if (s.path.replace(/\\/g, '/').toLowerCase() !== target) continue;
    try {
      callCli(['session', 'close', '--session', s.sessionId, '--destroy']);
      console.log(`closed stale session ${s.sessionId} holding ${s.path}`);
    } catch {
      // 清理失败则继续，后续激活会给出明确报错
    }
  }

  const opened = callCli(['open', '--path', resolve(project), '--headless', 'true']);
  sessionId = opened.sessionId;
  if (!sessionId) throw new Error('open 未返回 sessionId');

  const value = callCli([
    'invoke',
    '--session',
    sessionId,
    '--ext-uuid',
    'eda',
    '--code',
    DRC_CODE,
    '--timeout',
    '300000',
  ]);

  const violations = value.pages.reduce((n, p) => n + (p.violations?.length || 0), 0);
  const items = value.pages.reduce(
    (n, p) => n + (p.violations || []).reduce((m, v) => m + (v.primitives?.length || 0), 0),
    0,
  );
  const errors = value.pages.reduce(
    (n, p) => n + (p.violations || []).filter((v) => v.type !== 'warn').length,
    0,
  );
  const failures = value.pages.filter((p) => p.error).length;

  result = {
    generatedAt: new Date().toISOString(),
    source: { cli: CLI, projectPath: resolve(project), sessionId },
    project: value.project,
    projectUuid: value.uuid,
    summary: { pages: value.pages.length, failedPages: failures, violations, items, errors },
    pages: value.pages,
  };
} finally {
  if (sessionId) {
    try {
      callCli(['session', 'close', '--session', sessionId, '--destroy']);
    } catch {
      // 关闭失败不影响已取得的结果
    }
  }
}

const text = JSON.stringify(result, null, 2);
if (outPath) {
  mkdirSync(dirname(resolve(outPath)), { recursive: true });
  writeFileSync(resolve(outPath), `${text}\n`, 'utf8');
}
console.log(text);
