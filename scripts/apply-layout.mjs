#!/usr/bin/env node
/**
 * apply-layout.mjs —— 布局建议 → 副本写回 → 重开复检 → 三态判定
 *
 * 只动副本：把工程整目录复制到 out/layout-apply/<时间戳>/project 后在副本上操作，
 * 原工程（samples/ 或用户本地工程）一个字节都不改。
 *
 * 写回策略（--policy）：
 *   carry（默认）移动器件时把连在它焊盘上的走线端点、过孔一起平移，连线关系不变；
 *   raw          只挪器件，不碰铜（会拉断走线，用来说明"只挪器件不够"）。
 *
 * 逐条闸门（--gate，默认 strict）：每挪一个器件就在**同一会话**里跑一次 PCB DRC，
 * 只要违规数或任一规则数变多就立刻回滚该条移动，记 rejected；全部不增才保留。
 *
 * 用法：
 *   node scripts/apply-layout.mjs <工程.eprj3> [选项]
 *
 * 选项：
 *   --out <目录>      输出目录，默认 out/layout-apply/<yyyyMMdd-HHmmss>
 *   --max-moves <n>   最多移动几个器件，默认 12
 *   --max-move <mil>  单轴最大位移，默认 200
 *   --min-move <mil>  小于该位移不动，默认 20
 *   --clearance <mil> 器件间距保护，默认 10
 *   --policy <carry|raw>
 *   --gate <strict|none>
 *   --dry-run         只出计划，不打开 EDA、不写回
 *
 * 退出码：0 = NO_WORSE；2 = WORSE；1 = NOT_COMPLETED（没跑完就是没跑完，不包装）。
 */

import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { auditLayout, buildLayoutModel, designatorsFromNetlist, parseEpcb2 } from '../src/layout-audit.mjs';
import { DEFAULT_OPTIONS, computeCopperCarry, judgeLayoutResult, planMoves } from '../src/layout-plan.mjs';
import { diffNetlists } from '../src/pcb-diff.mjs';

const CLI = process.env.LCEDA_CLI || 'C:/Program Files/lceda-pro/lceda-pro.exe';

function parseArgs(argv) {
  const args = { project: null, out: null, netlist: null, options: { ...DEFAULT_OPTIONS }, policy: 'carry', gate: 'strict', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) { if (!args.project) args.project = token; continue; }
    const key = token.slice(2);
    const value = argv[i + 1];
    if (key === 'out') { args.out = value; i += 1; continue; }
    if (key === 'policy') { args.policy = value; i += 1; continue; }
    if (key === 'gate') { args.gate = value; i += 1; continue; }
    if (key === 'dry-run') { args.dryRun = true; continue; }
    if (key === 'netlist') { args.netlist = value; i += 1; continue; }
    const numeric = { 'max-moves': 'maxMoves', 'max-move': 'maxMove', 'min-move': 'minMove', clearance: 'clearance', 'edge-margin': 'edgeMargin' };
    if (numeric[key]) { args.options[numeric[key]] = Number(value); i += 1; continue; }
    throw new Error(`unknown option: ${token}`);
  }
  if (!args.project) throw new Error('usage: node scripts/apply-layout.mjs <project.eprj3> [--out dir] [--dry-run]');
  if (!['carry', 'raw'].includes(args.policy)) throw new Error(`unknown policy: ${args.policy}`);
  if (!['strict', 'none'].includes(args.gate)) throw new Error(`unknown gate: ${args.gate}`);
  return args;
}

function timestamp() {
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function findPcbFiles(projectPath) {
  const root = dirname(resolve(projectPath));
  const pcbDir = join(root, 'pcb');
  try {
    return readdirSync(pcbDir, { recursive: true })
      .filter(name => String(name).toLowerCase().endsWith('.epcb2'))
      .map(name => join(pcbDir, String(name)))
      .sort();
  } catch {
    return [];
  }
}

function callCli(args) {
  let stdout = '';
  try {
    stdout = execFileSync(CLI, args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    stdout = `${error.stdout || ''}`;
    if (!stdout.includes('{"ok"')) throw new Error(`CLI 调用失败：${error.message}`);
  }
  const line = stdout.split(/\r?\n/).map(item => item.trim()).filter(item => item.startsWith('{"ok"')).pop();
  if (!line) throw new Error(`CLI 未返回 JSON 信封：${stdout.slice(0, 400)}`);
  const envelope = JSON.parse(line);
  if (!envelope.ok) throw new Error(`CLI 返回失败：${JSON.stringify(envelope.error)}`);
  return envelope.value;
}

function queryMode() {
  try { return callCli(['mode', 'query']).mode || 'unknown'; } catch { return 'unknown'; }
}

/** 关掉同一路径的 CLI 会话，避免与上一次尝试抢锁；绝不动 origin=user 的窗口 */
function closeCliSessions(projectPath) {
  const target = resolve(projectPath).replace(/\\/g, '/').toLowerCase();
  let sessions = [];
  try { sessions = callCli(['session', 'list']) || []; } catch { return; }
  for (const item of sessions) {
    if (item.status !== 'alive' || item.origin !== 'cli' || !item.path) continue;
    if (item.path.replace(/\\/g, '/').toLowerCase() !== target) continue;
    try { callCli(['session', 'close', '--session', item.sessionId, '--destroy']); } catch { /* 忽略 */ }
  }
}

function runCode(projectPath, code, timeout = 300000) {
  closeCliSessions(projectPath);
  const sessionId = callCli(['open', '--path', projectPath, '--headless', 'true']).sessionId;
  if (!sessionId) throw new Error('open 未返回 sessionId');
  try {
    return callCli(['invoke', '--session', sessionId, '--ext-uuid', 'eda', '--code', code, '--timeout', String(timeout)]);
  } finally {
    try { callCli(['session', 'close', '--session', sessionId, '--destroy']); } catch { /* 忽略 */ }
  }
}

// ---------------------------------------------------------------- 会话内代码

function applyCode({ plan, padOffsetTable, policy, gate }) {
  return String.raw`
const plan = ${JSON.stringify(plan)};
const padOffsetTable = ${JSON.stringify(padOffsetTable)};
const policy = ${JSON.stringify(policy)};
const gate = ${JSON.stringify(gate)};

const rulesOf = (drc) => {
  const rules = {};
  for (const v of drc.violations || []) rules[v.ruleName] = (rules[v.ruleName] || 0) + 1;
  return rules;
};
const worseThan = (a, b) => {
  if ((b.totalCount || 0) > (a.totalCount || 0)) return true;
  const before = rulesOf(a);
  for (const [rule, count] of Object.entries(rulesOf(b))) if (count > (before[rule] || 0)) return true;
  return false;
};

await eda.dmt_Project.waitForReady().catch(() => false);
let pcbs = [];
for (let i = 0; i < 60; i += 1) {
  pcbs = await eda.dmt_Pcb.getAllPcbsInfo().catch(() => []);
  if (Array.isArray(pcbs) && pcbs.length) break;
  await new Promise((r) => setTimeout(r, 500));
}
if (!Array.isArray(pcbs) || !pcbs.length) throw new Error('工程内没有 PCB');

const out = [];
for (const pcb of pcbs) {
  const item = { name: pcb.name, ready: false, netlistBefore: null, baselineDrc: null, finalDrc: null, moves: [], errors: [], saved: null };
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(pcb.uuid);
    if (!tabId) throw new Error('openDocument 返回 undefined');
    await eda.dmt_EditorControl.activateDocument(tabId);
    item.ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
    if (!item.ready) throw new Error('PCB 文档 60 秒未就绪');

    item.netlistBefore = await eda.pcb_Net.getNetlist('JLCEDA');
    const base = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
    item.baselineDrc = { totalCount: base.totalCount, rules: rulesOf(base) };
    let current = item.baselineDrc;

    const all = await eda.pcb_PrimitiveComponent.getAll();
    const byId = new Map(all.map((c) => [c.getState_PrimitiveId(), c]));
    const byDesignator = new Map(all.map((c) => [c.getState_Designator(), c]));
    const padOffsets = padOffsetTable[pcb.name] || {};

    // 每挪一个器件：先记下它各焊盘的当前中心，挪完之后把端点落在这些焊盘上的走线/过孔一起平移。
    // 不用预先算好的 primitiveId：编辑器会在拖拽后拆分/合并/回收图元，按几何匹配才稳定。
    const shiftWithComponent = async (componentId, offsets, delta) => {
      const current = await eda.pcb_PrimitiveComponent.get(componentId);
      if (!current) throw new Error('component-missing:' + componentId);
      const from = { x: current.getState_X(), y: current.getState_Y() };
      const anchors = offsets.map((offset) => ({ x: from.x + offset.dx, y: from.y + offset.dy }));
      await eda.pcb_PrimitiveComponent.modify(componentId, { x: from.x + delta.dx, y: from.y + delta.dy });
      const stats = { segments: 0, vias: 0, skipped: 0 };
      if (policy !== 'carry' || !anchors.length) return stats;
      const hit = (x, y) => anchors.some((anchor) => Math.abs(anchor.x - x) <= 6 && Math.abs(anchor.y - y) <= 6);
      const lines = await eda.pcb_PrimitiveLine.getAll();
      for (const line of lines) {
        const sx = line.getState_StartX();
        const sy = line.getState_StartY();
        const ex = line.getState_EndX();
        const ey = line.getState_EndY();
        const startHit = hit(sx, sy);
        const endHit = hit(ex, ey);
        if (!startHit && !endHit) continue;
        try {
          await eda.pcb_PrimitiveLine.modify(line.getState_PrimitiveId(), {
            ...(startHit ? { startX: sx + delta.dx, startY: sy + delta.dy } : {}),
            ...(endHit ? { endX: ex + delta.dx, endY: ey + delta.dy } : {}),
          });
          stats.segments += (startHit ? 1 : 0) + (endHit ? 1 : 0);
        } catch (error) {
          stats.skipped += 1;
        }
      }
      const vias = await eda.pcb_PrimitiveVia.getAll();
      for (const via of vias) {
        const vx = via.getState_X();
        const vy = via.getState_Y();
        if (!hit(vx, vy)) continue;
        try {
          await eda.pcb_PrimitiveVia.modify(via.getState_PrimitiveId(), { x: vx + delta.dx, y: vy + delta.dy });
          stats.vias += 1;
        } catch (error) {
          stats.skipped += 1;
        }
      }
      return stats;
    };

    for (const move of plan[pcb.name] || []) {
      const comp = byId.get(move.componentId) || byDesignator.get(move.apiDesignator);
      if (!comp) { item.moves.push({ designator: move.designator, status: 'not-found' }); continue; }
      const id = comp.getState_PrimitiveId();
      const offsets = padOffsets[move.designator] || [];
      const record = { designator: move.designator, primitiveId: id, dx: move.dx, dy: move.dy, status: 'accepted' };
      try {
        const start = await eda.pcb_PrimitiveComponent.get(id);
        record.from = { x: start.getState_X(), y: start.getState_Y() };
        record.carry = await shiftWithComponent(id, offsets, { dx: move.dx, dy: move.dy });
        const after = await eda.pcb_PrimitiveComponent.get(id);
        record.to = { x: after.getState_X(), y: after.getState_Y() };
        if (gate === 'strict') {
          const drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
          record.drc = { totalCount: drc.totalCount, rules: rulesOf(drc) };
          if (worseThan(current, drc)) {
            record.carryBack = await shiftWithComponent(id, offsets, { dx: -move.dx, dy: -move.dy });
            const back = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
            current = { totalCount: back.totalCount, rules: rulesOf(back) };
            record.status = 'rejected';
            record.reason = 'drc-worse';
            record.drcAfterRollback = current.totalCount;
          } else {
            current = record.drc;
          }
        }
      } catch (error) {
        record.status = 'error';
        record.error = String(error);
      }
      item.moves.push(record);
    }

    const final = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
    item.finalDrc = { totalCount: final.totalCount, rules: rulesOf(final) };
    item.saved = await eda.pcb_Document.save();
  } catch (error) {
    item.errors.push({ error: String(error) });
  }
  out.push(item);
}
return out;
`;
}

function verifyCode(expected) {
  return String.raw`
const expected = ${JSON.stringify(expected)};
await eda.dmt_Project.waitForReady().catch(() => false);
let pcbs = [];
for (let i = 0; i < 60; i += 1) {
  pcbs = await eda.dmt_Pcb.getAllPcbsInfo().catch(() => []);
  if (Array.isArray(pcbs) && pcbs.length) break;
  await new Promise((r) => setTimeout(r, 500));
}
if (!Array.isArray(pcbs) || !pcbs.length) throw new Error('重开会话里没有 PCB');
const out = [];
for (const pcb of pcbs) {
  const item = { name: pcb.name, ready: false, drc: null, netlist: null, positions: {}, mismatch: [], errors: [] };
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(pcb.uuid);
    if (!tabId) throw new Error('openDocument 返回 undefined');
    await eda.dmt_EditorControl.activateDocument(tabId);
    item.ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
    if (!item.ready) throw new Error('重开 PCB 文档 60 秒未就绪');
    const all = await eda.pcb_PrimitiveComponent.getAll();
    for (const c of all) item.positions[c.getState_Designator()] = { x: c.getState_X(), y: c.getState_Y(), id: c.getState_PrimitiveId() };
    const drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
    item.drc = {
      state: drc.state, totalCount: drc.totalCount, failedItems: drc.failedItems,
      violations: (drc.violations || []).map((v) => ({ ruleName: v.ruleName, errorType: v.errorType, obj1: v.obj1, obj1Type: v.obj1Type, obj2: v.obj2 || null, explanation: v.explanation })),
    };
    item.netlist = await eda.pcb_Net.getNetlist('JLCEDA');
    const want = expected[pcb.name] || {};
    item.mismatch = Object.entries(want).filter(([designator, target]) => {
      const actual = item.positions[designator];
      if (!actual) return true;
      return Math.abs(actual.x - target.x) > 1 || Math.abs(actual.y - target.y) > 1;
    }).map(([designator, target]) => ({ designator, expected: target, actual: item.positions[designator] || null }));
  } catch (error) {
    item.errors.push(String(error));
  }
  out.push(item);
}
return out;
`;
}

// ---------------------------------------------------------------- 主流程

const args = parseArgs(process.argv.slice(2));
// 离线规划时 .epcb2 只有内部 Unique ID；给一块 PCB 网表就能把建议里的位号换成 R1001 这种。
const layoutDesignators = (() => {
  if (!args.netlist) return new Map();
  try {
    return designatorsFromNetlist(readFileSync(args.netlist, 'utf8'));
  } catch (error) {
    console.error(      `--netlist 读取失败（${args.netlist}）：${error.message}；位号将退回 .epcb2 内部 ID`);
    return new Map();
  }
})();
const project = resolve(args.project);
const outDir = resolve(args.out || join('out/layout-apply', timestamp()));
const copyDir = join(outDir, 'project');
const reportPath = join(outDir, 'layout-apply.json');
const markdownPath = join(outDir, 'layout-apply.md');

mkdirSync(outDir, { recursive: true });
cpSync(dirname(project), copyDir, { recursive: true, force: true });
const copyProject = join(copyDir, basename(project));

const mode = queryMode();
const pcbFiles = findPcbFiles(copyProject);
if (!pcbFiles.length) throw new Error('副本里没有 .epcb2');

// 1) 离线审查 + 位移计划 + 铜归属
const plans = [];
for (const file of pcbFiles) {
  const name = basename(file, '.epcb2');
  const text = readFileSync(file, 'utf8');
  const records = parseEpcb2(text);
  const audit = auditLayout(text, { designators: layoutDesignators });
  const model = buildLayoutModel(text, { designators: layoutDesignators });
  const plan = planMoves({
    pads: model.pads,
    components: model.components,
    suggestions: audit.suggestions,
    options: args.options,
  });
  const carry = computeCopperCarry(records, model.pads);
  const carryByName = {};
  const designatorById = new Map(model.components.map(component => [String(component.id), component.designator]));
  for (const [componentId, entries] of carry.byComponent) {
    const designator = designatorById.get(String(componentId));
    if (!designator) continue;
    carryByName[designator] = entries;
  }
  plans.push({
    pcb: name,
    file: relative(copyDir, file).replace(/\\/g, '/'),
    sha256Before: sha256(text),
    auditBefore: audit,
    model,
    plan,
    carry,
    carryByName,
    records,
  });
}

const planByName = {};
const carryByName = {};
const padOffsetsByName = {};
for (const item of plans) {
  planByName[item.pcb] = item.plan.moves;
  carryByName[item.pcb] = item.carryByName;
  // 每个器件各焊盘相对器件原点的偏移：写回时用它算「移动前后的焊盘中心」，按几何找铜。
  padOffsetsByName[item.pcb] = {};
  const compById = new Map(item.model.components.map(component => [String(component.id), component]));
  for (const pad of item.model.pads) {
    const component = compById.get(String(pad.componentId));
    if (!component) continue;
    if (!padOffsetsByName[item.pcb][component.designator]) padOffsetsByName[item.pcb][component.designator] = [];
    padOffsetsByName[item.pcb][component.designator].push({ dx: pad.x - component.x, dy: pad.y - component.y });
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  mode,
  policy: args.policy,
  gate: args.gate,
  object: { sourceProject: project, copyProject, outDir },
  options: args.options,
  dryRun: args.dryRun,
  plan: plans.map(item => ({
    pcb: item.pcb,
    moves: item.plan.moves.map(move => ({ designator: move.designator, dx: move.dx, dy: move.dy, clamped: move.clamped, copper: (item.carryByName[move.designator] || []).length })),
    skipped: item.plan.skipped,
    reason: item.plan.reason || null,
    copper: {
      lines: item.carry.lines.length,
      vias: item.carry.vias.length,
      unowned: item.carry.unowned.length,
      attachedLines: item.carry.lines.filter(line => line.startComp || line.endComp).length,
    },
    before: {
      components: item.auditBefore.components,
      pads: item.auditBefore.pads,
      nets: item.auditBefore.nets,
      totalLength: Math.round(item.auditBefore.totalNetLength),
      signalLength: Math.round(item.auditBefore.totalSignalLength),
      longest: (item.auditBefore.topNets || []).filter(net => !net.power)[0] || null,
    },
  })),
};

if (args.dryRun) {
  report.verdict = 'NOT_COMPLETED';
  report.reasons = ['dry-run'];
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ verdict: report.verdict, policy: args.policy, plan: report.plan, report: reportPath }, null, 2));
  process.exit(0);
}

// 2) 写回（副本）：同一会话内逐条移动 + DRC 闸门
let apply = null;
let applyError = null;
try {
  apply = runCode(copyProject, applyCode({ plan: planByName, padOffsetTable: padOffsetsByName, policy: args.policy, gate: args.gate }));
} catch (error) {
  applyError = String(error);
}
report.apply = apply || { error: applyError };

// 3) 重开复检（新会话）
const expected = {};
for (const pcb of apply || []) {
  expected[pcb.name] = {};
  for (const move of pcb.moves || []) {
    if (move.status !== 'accepted' || !move.to) continue;
    const apiDesignator = String(move.designator).replace(/^[a-z]+_/, '');
    expected[pcb.name][apiDesignator] = move.to;
  }
}
let verify = null;
let verifyError = null;
if (apply && !applyError) {
  try {
    verify = runCode(copyProject, verifyCode(expected));
  } catch (error) {
    verifyError = String(error);
  }
}
report.verify = verify || { error: verifyError };

// 4) 离线复审（读保存后的 .epcb2）
const afterAudits = [];
for (const item of plans) {
  const file = join(copyDir, item.file);
  const text = readFileSync(file, 'utf8');
  const afterDesignators = designatorsFromNetlist(verify?.find(pcb => pcb.name === item.pcb)?.netlist || '');
  const audit = auditLayout(text, { designators: afterDesignators.size ? afterDesignators : layoutDesignators });
  afterAudits.push({
    pcb: item.pcb,
    sha256After: sha256(text),
    changedOnDisk: sha256(text) !== item.sha256Before,
    auditAfter: audit,
  });
}
report.after = afterAudits.map(item => ({
  pcb: item.pcb,
  sha256After: item.sha256After,
  changedOnDisk: item.changedOnDisk,
  totalLength: Math.round(item.auditAfter.totalNetLength),
  signalLength: Math.round(item.auditAfter.totalSignalLength),
  longest: (item.auditAfter.topNets || []).filter(net => !net.power)[0] || null,
  suggestions: item.auditAfter.suggestions.length,
}));

// 5) 连通性
const connectivity = [];
for (const item of plans) {
  const appliedPcb = (apply || []).find(p => p.name === item.pcb);
  const verifiedPcb = (verify || []).find(p => p.name === item.pcb);
  const beforeText = appliedPcb?.netlistBefore || '';
  const afterText = verifiedPcb?.netlist || '';
  let diff = { status: 'NOT_COMPARED', findings: [] };
  if (beforeText && afterText) {
    try { diff = diffNetlists(beforeText, afterText); } catch (error) { diff = { status: 'ERROR', findings: [], error: String(error) }; }
  }
  connectivity.push({
    pcb: item.pcb,
    status: diff.status,
    findings: diff.findings || [],
    beforeSha256: beforeText ? sha256(beforeText) : null,
    afterSha256: afterText ? sha256(afterText) : null,
  });
}
report.connectivity = connectivity;

// 6) 判定
const incomplete = [];
if (applyError) incomplete.push(`apply-failed:${applyError.slice(0, 200)}`);
if (verifyError) incomplete.push(`verify-failed:${verifyError.slice(0, 200)}`);
const acceptedMoves = [];
const rejectedMoves = [];
for (const pcb of apply || []) {
  if (!pcb.ready) incomplete.push(`pcb-not-ready:${pcb.name}`);
  if (!pcb.saved) incomplete.push(`save-failed:${pcb.name}`);
  for (const error of pcb.errors || []) incomplete.push(`apply-error:${pcb.name}:${JSON.stringify(error).slice(0, 160)}`);
  for (const move of pcb.moves || []) {
    if (move.status === 'accepted') acceptedMoves.push({ pcb: pcb.name, ...move });
    else rejectedMoves.push({ pcb: pcb.name, ...move });
  }
}
for (const pcb of verify || []) {
  if (!pcb.ready) incomplete.push(`reopen-not-ready:${pcb.name}`);
  if (pcb.errors?.length) incomplete.push(`reopen-error:${pcb.name}:${String(pcb.errors[0]).slice(0, 160)}`);
  if (pcb.mismatch?.length) incomplete.push(`position-mismatch:${pcb.name}:${pcb.mismatch.map(m => m.designator).join(',')}`);
  if (!pcb.drc) incomplete.push(`drc-missing:${pcb.name}`);
}
if (!acceptedMoves.length) incomplete.push('no-move-accepted');

const rulesOf = drc => {
  const rules = {};
  for (const violation of drc?.violations || []) rules[violation.ruleName] = (rules[violation.ruleName] || 0) + 1;
  return rules;
};
const beforeSignal = report.plan.reduce((sum, item) => sum + (item.before.signalLength || 0), 0);
const afterSignal = report.after.reduce((sum, item) => sum + (item.signalLength || 0), 0);
const baselineDrc = (apply || [])[0]?.baselineDrc || null;
const verifyDrc = (verify || [])[0]?.drc || null;
const totalConnectivityFindings = connectivity.reduce((n, item) => n + (item.findings?.length || 0), 0);

report.drc = {
  baseline: baselineDrc ? { totalCount: baselineDrc.totalCount, rules: baselineDrc.rules } : null,
  after: verifyDrc ? { totalCount: verifyDrc.totalCount, rules: rulesOf(verifyDrc) } : null,
};
report.moves = { accepted: acceptedMoves, rejected: rejectedMoves };
report.metrics = {
  planned: report.plan.reduce((n, item) => n + item.moves.length, 0),
  accepted: acceptedMoves.length,
  rejected: rejectedMoves.length,
  signalLengthBefore: beforeSignal,
  signalLengthAfter: afterSignal,
  delta: afterSignal - beforeSignal,
  connectivityFindings: totalConnectivityFindings,
};
if (!baselineDrc) incomplete.push('baseline-drc-missing');

const verdict = judgeLayoutResult({
  completed: incomplete.length === 0,
  before: { drc: report.drc.baseline || { totalCount: 0, rules: {} }, signalLength: beforeSignal },
  after: {
    drc: report.drc.after || { totalCount: 0, rules: {} },
    signalLength: afterSignal,
    netlistDiff: { status: totalConnectivityFindings ? 'ISSUES_FOUND' : 'PASSED', findings: [] },
    appliedMoves: acceptedMoves.length,
    incompleteReason: incomplete.join('; '),
  },
});
report.verdict = verdict.verdict;
report.reasons = [...verdict.reasons, ...incomplete];
writeFileSync(reportPath, JSON.stringify(report, null, 2));

// 7) Markdown
const rows = report.plan.map((item, index) => {
  const after = report.after[index];
  return [item.pcb,
    `${item.before.signalLength}`,
    `${after?.signalLength ?? '-'}`,
    `${item.before.longest ? `${item.before.longest.net} ${Math.round(item.before.longest.length)}` : '-'}`,
    `${after?.longest ? `${after.longest.net} ${Math.round(after.longest.length)}` : '-'}`,
    `${item.moves.length}`,
    `${item.skipped.length}`];
});
const skipCounts = {};
for (const item of report.plan) for (const skip of item.skipped) skipCounts[skip.reason] = (skipCounts[skip.reason] || 0) + 1;
const markdown = [
  '# 布局写回与复检',
  '',
  `- 时间：${report.generatedAt}`,
  `- EDA 模式：${mode}`,
  `- 策略：${args.policy}（铜跟随） / 闸门：${args.gate}`,
  `- 源工程：\`${project}\``,
  `- 副本：\`${copyProject}\``,
  `- 结论：**${report.verdict}**${report.reasons.length ? `（${report.reasons.join('；')}）` : ''}`,
  '',
  '## 前后对照',
  '',
  '| PCB | 信号 MST 前 | 信号 MST 后 | 最长网络 前 | 最长网络 后 | 计划移动 | 跳过 |',
  '| --- | ---: | ---: | --- | --- | ---: | ---: |',
  ...rows.map(row => `| ${row.join(' | ')} |`),
  '',
  `- DRC：基线 ${report.drc.baseline ? report.drc.baseline.totalCount : '-'} 条 → 复检 ${report.drc.after ? report.drc.after.totalCount : '-'} 条`,
  `- 移动：计划 ${report.metrics.planned}，保留 ${report.metrics.accepted}，回滚 ${report.metrics.rejected}`,
  `- 连通性差异：${totalConnectivityFindings} 条`,
  `- 信号 MST：${beforeSignal} → ${afterSignal} mil（${afterSignal - beforeSignal >= 0 ? '+' : ''}${afterSignal - beforeSignal}）`,
  '',
  '## 逐条结果',
  '',
  '| 器件 | dx | dy | 结果 | 该步 DRC | 原因 |',
  '| --- | ---: | ---: | --- | ---: | --- |',
  ...report.moves.accepted.concat(report.moves.rejected).map(move =>
    `| ${move.designator} | ${move.dx ?? '-'} | ${move.dy ?? '-'} | ${move.status} | ${move.drc ? move.drc.totalCount : '-'} | ${move.reason || move.error || ''} |`),
  '',
  '## 跳过原因',
  '',
  ...(Object.keys(skipCounts).length ? Object.entries(skipCounts).map(([reason, count]) => `- ${reason}: ${count}`) : ['- 无']),
  '',
  '## 边界',
  '',
  '- 只移动器件与「落在其焊盘上的走线端点/过孔」；不重新布线、不重新铺铜、不重算飞线。',
  '- 间距保护用器件包围盒 + 固定 clearance，不是真实 DRC 规则；异形板框、keepout、丝印、热与机械应力未检查。',
  '- DRC 闸门在**同一会话**内逐条跑，复检在**新会话**重开副本后独立跑；两者不一致时以复检为准并判 NOT_COMPLETED。',
].join('\n');
writeFileSync(markdownPath, markdown);

console.log(JSON.stringify({
  verdict: report.verdict,
  reasons: report.reasons,
  accepted: acceptedMoves.map(move => `${move.designator} ${move.dx},${move.dy} drc=${move.drc ? move.drc.totalCount : '-'}`),
  rejected: rejectedMoves.map(move => `${move.designator} ${move.reason || move.status}`),
  drc: report.drc,
  metrics: report.metrics,
  report: reportPath,
  markdown: markdownPath,
  copy: copyProject,
}, null, 2));

process.exitCode = report.verdict === 'NO_WORSE' ? 0 : report.verdict === 'WORSE' ? 2 : 1;