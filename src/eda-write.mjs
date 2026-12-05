/**
 * eda-write.mjs —— 原理图写回的两个最小原语（都只动一个引脚）：
 *
 * 1) 改网络名：该引脚的导线本身带显式网络名（如 P3V3），删除后按同一线段重新命名。
 * 2) 改接网络：该引脚的导线没有显式网络名（网络由电源符号决定），删除旧导线，
 *    从引脚保留一小段不碰任何其他引脚的导线，并把它命名成目标网络。
 *
 * 两者都只改变连接关系，不新增器件、不改拓扑其它部分。语义与
 * docs/integration/2026-12-04-fix-writeback.md 第 3 节记录的那次写回一致。
 *
 * 调用方必须先复制工程到副本（scripts/agent-run.mjs 会做），本模块不检查路径是否原始工程。
 */

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const DEFAULT_CLI = 'C:/Program Files/lceda-pro/lceda-pro.exe';

export function normalizeWireLine(line) {
  const axis = (a, b, c, d) => (a === c || b === d) && (a !== c || b !== d);
  const result = [];
  for (const group of typeof line?.[0] === 'number' ? [line] : line || []) {
    if (!Array.isArray(group) || group.length < 4 || group.length % 2 || !group.every(Number.isFinite)) throw new Error('导线坐标格式未核实');
    const continuous = group.every((_, i) => i % 2 || i + 3 >= group.length || axis(...group.slice(i, i + 4)));
    if (continuous) result.push(group);
    // 某些画布读回为独立线段的扁平串；只在连续折线不成立而逐段成立时解码。
    else if (group.length % 4 === 0 && group.every((_, i) => i % 4 || axis(...group.slice(i, i + 4)))) {
      for (let i = 0; i < group.length; i += 4) result.push(group.slice(i, i + 4));
    } else throw new Error('无法证明导线几何，拒绝先删后猜');
  }
  if (!result.length) throw new Error('导线没有有效线段');
  return result;
}

export function lcedaCli() {
  return process.env.LCEDA_CLI || process.env.LCEDA_PRO_EXE || DEFAULT_CLI;
}

function callCli(args, cli = lcedaCli()) {
  let stdout = '';
  try {
    stdout = execFileSync(cli, args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    stdout = `${error.stdout || ''}`;
    if (!stdout.includes('{"ok"')) throw new Error(`CLI 失败：${error.message}`);
  }
  const line = stdout.split(/\r?\n/).map(item => item.trim()).filter(item => item.startsWith('{"ok"')).pop();
  if (!line) throw new Error(`CLI 未返回 JSON 信封：${stdout.slice(0, 300)}`);
  const envelope = JSON.parse(line);
  if (!envelope.ok) throw new Error(`CLI 返回失败：${JSON.stringify(envelope.error)}`);
  return envelope.value;
}

function normalizePath(path) {
  return resolve(path).replace(/\\/g, '/').toLowerCase();
}

/** 关掉所有指向该工程的 alive CLI 会话，避免残留会话占住渲染槽。 */
export function closeSessionsFor(project, cli = lcedaCli()) {
  const target = normalizePath(project);
  let sessions = [];
  try {
    sessions = callCli(['session', 'list'], cli) || [];
  } catch {
    return [];
  }
  const closed = [];
  for (const item of sessions) {
    if (item.status !== 'alive' || item.origin !== 'cli' || !item.path) continue;
    if (normalizePath(item.path) !== target) continue;
    try {
      callCli(['session', 'close', '--session', item.sessionId, '--destroy'], cli);
      closed.push(item.sessionId);
    } catch { /* 关不掉就留给调用方处理 */ }
  }
  return closed;
}

const WORK_CODE = String.raw`
const ck = (r) => { if (!r || r.ok !== true) throw new Error('API failed: ' + JSON.stringify(r && r.error ? r.error : r)); return r.value; };
const V = (r) => (r && r.ok === true && Object.prototype.hasOwnProperty.call(r, 'value')) ? r.value : r;
const { DESIG, PIN, TARGET, EXPECT } = __PARAMS__;
const delay = (ms) => new Promise(r => setTimeout(r, ms));
const flat = (l) => { if (!Array.isArray(l)) return []; return typeof l[0] === 'number' ? l : l.flat(Infinity); };
const groups = (l) => typeof l[0] === 'number' ? [l] : l;
const pts = (l) => { const f = flat(l); const out = []; for (let i = 0; i + 1 < f.length; i += 2) out.push([f[i], f[i + 1]]); return out; };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

await eda.dmt_Project.waitForReady().catch(() => false);
let info = null;
for (let i = 0; i < 40 && !info; i += 1) { info = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null); if (!info) await delay(500); }
if (!info) throw new Error('project info unavailable');
let pages = [];
for (let i = 0; i < 40 && !pages.length; i += 1) { pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => null)) || []; if (!pages.length) await delay(500); }
if (!pages.length) throw new Error('no schematic pages');

let found = null;
for (let pass = 0; pass < 3 && !found; pass += 1) {
  for (const page of pages) {
    const tab = await eda.dmt_EditorControl.openDocument(page.uuid);
    if (!tab) continue;
    if (!await eda.dmt_EditorControl.activateDocument(tab)) continue;
    if (!await eda.dmt_EditorControl.waitForDocumentReady(tab, 60000)) continue;
    const comps = (await eda.sch_PrimitiveComponent.getAll()) || [];
    const comp = comps.find((c) => { try { return c.getState_Designator() === DESIG; } catch (e) { return false; } });
    if (!comp) continue;
    const sch = await eda.dmt_Schematic.getSchematicInfo(page.parentSchematicUuid);
    found = { page, comp, comps, identity: { projectId: info.uuid, schematicName: sch.name, pageName: page.name } };
    break;
  }
}
if (!found) throw new Error('component not found: ' + DESIG);

const compId = found.comp.getState_PrimitiveId();
const pins = ck(await eda.sch_SourcePin.getGeometry({ ...found.identity, primitiveId: compId }));
const pin = pins.find((p) => String(p.pinNumber) === PIN);
if (!pin) throw new Error('pin not found: ' + PIN + ' on ' + DESIG);
const pinPoint = [pin.x, pin.y];

const compType = (comp) => { try { return comp.getState_ComponentType(); } catch (e) { return ''; } };
const compNet = (comp) => { try { return comp.getState_Net(); } catch (e) { return ''; } };
const compDesignator = (comp) => { try { return comp.getState_Designator(); } catch (e) { return ''; } };

// 页内所有器件的引脚坐标，用来判断“这段导线会不会碰到别的引脚”
const allPins = [];
for (const comp of found.comps) {
  let geo = [];
  try { geo = ck(await eda.sch_SourcePin.getGeometry({ ...found.identity, primitiveId: comp.getState_PrimitiveId() })); } catch (e) { geo = []; }
  for (const item of geo || []) allPins.push({ designator: compDesignator(comp), number: String(item.pinNumber), point: [item.x, item.y], type: compType(comp), net: compNet(comp) });
}

const wires = V(await eda.sch_PrimitiveWire.getAll());
const touching = wires.map((w) => ({ id: w.getState_PrimitiveId(), net: w.getState_Net(), line: w.getState_Line() }))
  .filter((w) => pts(w.line).some((p) => dist(p, pinPoint) < 0.3));
if (touching.length !== 1) throw new Error('expected exactly 1 wire on ' + DESIG + '.' + PIN + ', got ' + touching.length + ': ' + JSON.stringify(touching));
const wire = touching[0];
const normalizeWireLine = __WIRE_NORMALIZE__;
const normalizedLine = normalizeWireLine(wire.line);
const vertices = pts(wire.line);
if (vertices.length < 2) throw new Error('wire has no segment');

const otherPinsOnWire = allPins.filter((item) => item.point && dist(item.point, pinPoint) >= 0.3
  && vertices.some((v) => dist(v, item.point) < 0.3));

const identity = found.identity;
const removeWire = async () => ck(await eda.sch_SourcePrimitiveWire.remove({ ...identity, primitiveId: wire.id }));
const addWire = async (line, net) => ck(await eda.sch_SourcePrimitiveWire.add({ ...identity, line, net }));
const finish = async (mode, added, extra) => {
  const barrier = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
  const saved = await eda.sch_Document.save();
  let persisted = null;
  try { persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId: info.uuid, timeoutMs: 60000 }); } catch (e) { persisted = 'unavailable'; }
  return Object.assign({ mode, page: found.page.name, identity, component: DESIG, componentId: compId, pinNumber: PIN, pin: pinPoint,
    wire, removed: wire.id, added, consistent: !!(barrier && barrier.ok !== false), saved, persisted }, extra || {});
};

// 情况一：导线自己带显式网络名 —— 按同一线段改名
if (wire.net) {
  if (EXPECT !== null && wire.net !== EXPECT) throw new Error('wire net is ' + wire.net + ', expected ' + EXPECT);
  if (otherPinsOnWire.some(item => item.type !== 'netflag')) throw new Error('named conductor also contains other component pins; automatic branch splitting is not supported');
  await removeWire();
  const added = await addWire(normalizedLine, TARGET);
  return await finish('rename', added, { fromNet: wire.net });
}

// 情况二：导线网络由电源符号决定（自身没有名字）—— 断开旧符号，保留一小段并命名成目标网络
if (EXPECT !== null) {
  if (!otherPinsOnWire.length) throw new Error('unnamed wire does not touch any named source; cannot prove it belongs to ' + EXPECT);
  const wrong = otherPinsOnWire.filter((item) => item.type !== 'netflag' || item.net !== EXPECT);
  if (wrong.length) throw new Error('unnamed wire touches other pins that are not netflags on ' + EXPECT + ': ' + JSON.stringify(wrong));
}

const segments = [];
// 每个多段线组独立，不能把两个组之间补成一条不存在的线段。
for (const group of normalizedLine) {
  const points = pts(group);
  for (let i = 0; i + 1 < points.length; i += 1) segments.push([points[i], points[i + 1]]);
}
const withPin = segments.filter((seg) => dist(seg[0], pinPoint) < 0.3 || dist(seg[1], pinPoint) < 0.3);
if (!withPin.length) throw new Error('wire does not contain pin coordinate as a vertex');
const freeEnd = (seg) => { const other = dist(seg[0], pinPoint) < 0.3 ? seg[1] : seg[0]; return !allPins.some((item) => item.point && dist(item.point, other) < 0.3); };
const candidates = withPin.filter((seg) => freeEnd(seg)).sort((a, b) => {
  const len = (seg) => dist(seg[0], seg[1]);
  return len(a) - len(b) || 0;
});
let stub;
if (candidates.length) {
  stub = candidates[0];
} else {
  // 没有空闲端点：从引脚沿最近一段的方向拉一小段，长度 25 mil，若碰到引脚再缩短
  const seg = withPin.map((item) => item).sort((a, b) => dist(a[0], a[1]) - dist(b[0], b[1]))[0];
  const other = dist(seg[0], pinPoint) < 0.3 ? seg[1] : seg[0];
  const length = dist(other, pinPoint) || 1;
  let unit = [(other[0] - pinPoint[0]) / length, (other[1] - pinPoint[1]) / length];
  // API 坐标单位 10 mil；25 mil = 2.5，且不超过原线段的三分之一。
  let size = Math.min(2.5, length / 3);
  let end = [pinPoint[0] + unit[0] * size, pinPoint[1] + unit[1] * size];
  while (allPins.some((item) => item.point && dist(item.point, end) < 0.3) && size > 0.5) { size /= 2; end = [pinPoint[0] + unit[0] * size, pinPoint[1] + unit[1] * size]; }
  if (size <= 0.3 || allPins.some(item => item.point && dist(item.point, end) < 0.3)) throw new Error('no isolated local wire stub can be proven');
  stub = [pinPoint, end];
}
await removeWire();
const added = await addWire([stub[0][0], stub[0][1], stub[1][0], stub[1][1]], TARGET);
return await finish('reattach', added, { fromNet: EXPECT, stub });
`;

export function compileChangeScript({ designator, pin, fromNet = null, toNet }) {
  // 一次插入全部不可信字符串。参数中的占位符文本不会再参与后续替换。
  return WORK_CODE.replace('__WIRE_NORMALIZE__', normalizeWireLine.toString()).replace('__PARAMS__', () => JSON.stringify({
    DESIG: String(designator), PIN: String(pin), TARGET: String(toNet), EXPECT: fromNet == null ? null : String(fromNet),
  }));
}

/**
 * 改某个引脚的网络：导线有显式网络名就改名，没有名字（由电源符号决定）就改接到目标网络。
 *
 * @param {string} project 工程 .eprj3 路径（必须是副本）
 * @param {{designator: string, pin: string|number, fromNet?: string|null, toNet: string, timeout?: number}} change
 * @returns {object} EDA 侧回执：mode / page / identity / wire / removed / added / saved / persisted
 */
export function changePinNet(project, { designator, pin, fromNet = null, toNet, timeout = 180000 } = {}) {
  if (!designator || pin === undefined || pin === null || !toNet) {
    throw new Error('changePinNet 需要 designator、pin 与 toNet');
  }
  const cli = lcedaCli();
  const code = compileChangeScript({ designator, pin, fromNet, toNet });

  closeSessionsFor(project, cli);
  const sessionId = callCli(['open', '--path', resolve(project), '--headless', 'true'], cli).sessionId;
  if (!sessionId) throw new Error('open 未返回 sessionId');
  try {
    const result = callCli(['invoke', '--session', sessionId, '--ext-uuid', 'eda', '--code', code, '--timeout', String(timeout)], cli);
    if (!result || result.saved !== true || result.consistent !== true || result.persisted?.ok !== true)
      throw new Error(`写回未证明一致且落盘：${JSON.stringify(result).slice(0, 400)}`);
    return result;
  } finally {
    try { callCli(['session', 'close', '--session', sessionId, '--destroy'], cli); } catch { /* 忽略 */ }
  }
}
