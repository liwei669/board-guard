#!/usr/bin/env node
/**
 * review-project.mjs —— 一条命令跑完真实工程接入：打开 → 导网表 → 真实 DRC → 审查
 *
 * 用法：
 *   node scripts/review-project.mjs <工程.eprj3> <config.json> [输出目录]
 *
 * 依赖：本机已安装嘉立创EDA专业版（CLI 内置），默认路径
 *   C:/Program Files/lceda-pro/lceda-pro.exe，可用环境变量 LCEDA_CLI 覆盖。
 *
 * 输出：
 *   <输出目录>/<工程名>.review.json   完整机器可读结果
 *   <输出目录>/<工程名>.review.md     人读报告
 *
 * 退出码：0 通过；2 发现问题；3 待确认；1 执行失败。
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { auditNetlist } from '../src/audit.mjs';
import { summarizeNetlist, pickPrimarySheet } from '../src/netlist-set.mjs';
import { diffNetlists } from '../src/pcb-diff.mjs';
import { auditLayout, designatorsFromNetlist } from '../src/layout-audit.mjs';
import { assessReview } from '../src/review-result.mjs';

const CLI = process.env.LCEDA_CLI || process.env.LCEDA_PRO_EXE || 'C:/Program Files/lceda-pro/lceda-pro.exe';
const rawArgs = process.argv.slice(2);
const flags = new Set(rawArgs.filter(arg => arg.startsWith('--')));
const positional = rawArgs.filter(arg => !arg.startsWith('--'));
const project = positional[0];
const configPath = positional[1];
const outDir = resolve(positional[2] || 'out/review');
// --dump-netlists 把这次审查用到的原理图/PCB 网表原文落到 outDir，便于离线复核
// （scripts/netlist-diff-classify.mjs 直接吃这两个文件）。
const dumpNetlists = flags.has('--dump-netlists');
if (!project || !configPath) {
  console.error('usage: node scripts/review-project.mjs <project.eprj3> <config.json> [outDir] [--dump-netlists]');
  process.exit(1);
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

const WORK_CODE = String.raw`
await eda.dmt_Project.waitForReady().catch(() => false);
let pages = [];
for (let i = 0; i < 60; i += 1) {
  pages = await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => []);
  if (Array.isArray(pages) && pages.length) break;
  await new Promise((r) => setTimeout(r, 500));
}
if (!pages.length) throw new Error('工程内没有原理图图页（等待 30 秒）');

// 网表按原理图文档导出，不是按工程导出：先把图页按所属原理图分组。
const groups = [];
const index = new Map();
for (const page of pages) {
  const key = page.parentSchematicUuid || page.uuid;
  if (!index.has(key)) { index.set(key, { schematic: key, pages: [] }); groups.push(index.get(key)); }
  index.get(key).pages.push(page);
}

const drc = [];
for (const page of pages) {
  const item = { name: page.name, page: page.uuid, schematic: page.parentSchematicUuid || page.uuid };
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
    if (!tabId) throw new Error('openDocument 返回 undefined');
    if (!await eda.dmt_EditorControl.activateDocument(tabId)) throw new Error('activateDocument 返回 false');
    item.ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
    if (!item.ready) throw new Error('文档在 60 秒内未就绪');
    const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
    if (consistent?.ok !== true) throw new Error('原理图一致性屏障未通过');
    item.violations = await eda.sch_Drc.check(true, false, true);
  } catch (error) {
    item.error = String(error);
  }
  drc.push(item);
}

const sheets = [];
for (const group of groups) {
  const item = { schematic: group.schematic, pages: group.pages.map((p) => p.uuid), pageNames: group.pages.map((p) => p.name) };
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(group.pages[0].uuid);
    if (!tabId) throw new Error('openDocument 返回 undefined');
    if (!await eda.dmt_EditorControl.activateDocument(tabId)) throw new Error('activateDocument 返回 false');
    const ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
    if (!ready) throw new Error('文档在 60 秒内未就绪');
    const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
    if (consistent?.ok !== true) throw new Error('导出前原理图一致性屏障未通过');
    const file = await eda.sch_ManufactureData.getNetlistFile('sheet-' + group.schematic, 'JLCEDA');
    if (!file) throw new Error('getNetlistFile 未返回文件');
    const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
    item.netlist = { name: file.name, size: file.size, bytes };
  } catch (error) {
    item.error = String(error);
  }
  sheets.push(item);
}

// PCB 层：打开每块 PCB，跑真实 PCB DRC，并导出 PCB 网表。
// 这是“原理图连对了但板子做错了”的那一层，不能只看原理图。
const pcbs = [];
let pcbEnumerationError = null;
const pcbItems = await eda.dmt_Pcb.getAllPcbsInfo().catch(error => { pcbEnumerationError = String(error); return []; });
for (const pcb of pcbItems) {
  const item = { uuid: pcb.uuid, name: pcb.name, itemType: pcb.itemType };
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(pcb.uuid);
    if (!tabId) throw new Error('openDocument 返回 undefined');
    if (!await eda.dmt_EditorControl.activateDocument(tabId)) throw new Error('PCB activateDocument 返回 false');
    item.ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
    if (!item.ready) throw new Error('PCB 文档在 60 秒内未就绪');
    const result = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
    item.drc = {
      state: result.state,
      totalCount: result.totalCount,
      failedItems: result.failedItems,
      checkedAt: result.checkedAt || null,
      groups: result.groups || [],
      violations: (result.violations || []).map(v => ({
        ruleName: v.ruleName,
        errorType: v.errorType,
        layerIds: v.layerIds || [],
        position: v.position || null,
        obj1: v.obj1,
        obj1Type: v.obj1Type,
        obj2: v.obj2 || null,
        obj2Type: v.obj2Type || null,
        explanation: v.explanation,
        minDistance: v.minDistance ?? null,
        clearance: v.clearance ?? null,
        globalIndex: v.globalIndex,
      })),
    };
    item.netlist = await eda.pcb_Net.getNetlist('JLCEDA');
  } catch (error) {
    item.error = String(error);
  }
  pcbs.push(item);
}

const info = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
return { project: info && info.friendlyName, uuid: info && info.uuid, pages: drc, sheets, pcbs, pcbEnumerationError };
`;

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
  if (!envelope.ok) {
    const error = envelope.error || {};
    const hint = error.code === 'REQUEST_TIMEOUT'
      ? '（渲染槽可能被僵尸会话占住：先运行 node scripts/eda-sessions.mjs --clean 再重试）'
      : '';
    throw new Error(`CLI 返回失败：${JSON.stringify(error)}${hint}`);
  }
  return envelope.value;
}

const esc = value => String(value ?? '').replace(/\|/g, '\\|');

// config.pcbDiff is opt-in: it can only declare mechanical repeats (mounting holes
// that legitimately share one designator and have no net), never silence a wiring
// difference. Unknown keys are rejected instead of being ignored.
function normalizePcbDiffOptions(config) {
  const section = config?.pcbDiff;
  if (section === undefined || section === null) return {};
  if (typeof section !== 'object' || Array.isArray(section)) {
    throw new Error('config.pcbDiff must be an object when provided.');
  }
  const allowed = ['mechanicalDuplicates'];
  for (const key of Object.keys(section)) {
    if (!allowed.includes(key)) throw new Error(`Unsupported config.pcbDiff key: ${key}`);
  }
  if (section.mechanicalDuplicates === undefined) return {};
  if (!Array.isArray(section.mechanicalDuplicates)) {
    throw new Error('config.pcbDiff.mechanicalDuplicates must be an array of designators.');
  }
  return { mechanicalDuplicates: section.mechanicalDuplicates };
}
const table = (headers, rows) => [
  `| ${headers.join(' | ')} |`,
  `| ${headers.map(() => '---').join(' | ')} |`,
  ...rows.map(row => `| ${row.map(esc).join(' | ')} |`),
].join('\n');

let sessionId = null;
let work;
try {
  const target = resolve(project).replace(/\\/g, '/').toLowerCase();
  for (const item of callCli(['session', 'list']) || []) {
    if (item.status !== 'alive' || item.origin !== 'cli' || !item.path) continue;
    if (item.path.replace(/\\/g, '/').toLowerCase() !== target) continue;
    try { callCli(['session', 'close', '--session', item.sessionId, '--destroy']); } catch { /* 后续激活会给出明确报错 */ }
  }
  sessionId = callCli(['open', '--path', resolve(project), '--headless', 'true']).sessionId;
  if (!sessionId) throw new Error('open 未返回 sessionId');
  work = callCli(['invoke', '--session', sessionId, '--ext-uuid', 'eda', '--code', WORK_CODE, '--timeout', '300000']);
} finally {
  if (sessionId) { try { callCli(['session', 'close', '--session', sessionId, '--destroy']); } catch { /* 关闭失败不影响结果 */ } }
}

const sheets = (work.sheets || []).map(item => {
  const text = item.netlist ? Buffer.from(item.netlist.bytes).toString('utf8') : '';
  const summary = item.error
    ? { components: 0, nets: 0, error: item.error }
    : summarizeNetlist(text);
  return {
    schematic: item.schematic,
    pages: item.pages,
    pageNames: item.pageNames,
    name: item.netlist?.name || null,
    size: item.netlist?.size || 0,
    components: summary.components,
    nets: summary.nets,
    error: summary.error,
    text,
  };
});

const pcbTexts = new Map();
const pcbReports = (work.pcbs || []).map(item => {
  const text = typeof item.netlist === 'string' ? item.netlist : '';
  let summary = { components: 0, nets: 0, error: null };
  if (text) {
    try {
      summary = summarizeNetlist(text);
    } catch (error) {
      summary = { components: 0, nets: 0, error: String(error) };
    }
    pcbTexts.set(item.uuid, text);
  }
  return {
    uuid: item.uuid,
    name: item.name,
    itemType: item.itemType,
    ready: item.ready === true,
    error: item.error || null,
    drc: item.drc ? {
      state: item.drc.state,
      totalCount: item.drc.totalCount,
      failedItems: item.drc.failedItems,
      checkedAt: item.drc.checkedAt,
      groups: item.drc.groups,
      violations: item.drc.violations,
    } : null,
    netlist: {
      size: text.length,
      sha256: text ? createHash('sha256').update(text).digest('hex') : null,
      components: summary.components,
      nets: summary.nets,
      error: summary.error || (!text ? 'PCB 网表导出为空' : null),
    },
  };
});

// PCB 网表的组件 key 就是 .epcb2 里的 Unique ID，用它把内部 ID 换成人能读的位号。
const pcbDesignators = new Map();
for (const text of pcbTexts.values()) {
  for (const [id, designator] of designatorsFromNetlist(text)) {
    if (!pcbDesignators.has(id)) pcbDesignators.set(id, designator);
  }
}

const layoutReports = [];
for (const file of findPcbFiles(project)) {
  try {
    const audit = auditLayout(readFileSync(file, 'utf8'), { designators: pcbDesignators });
    layoutReports.push({
      file: relative(dirname(resolve(project)), file).replace(/\\/g, '/'),
      ...audit,
    });
  } catch (error) {
    layoutReports.push({
      file: relative(dirname(resolve(project)), file).replace(/\\/g, '/'),
      error: String(error),
      components: 0,
      pads: 0,
      nets: 0,
      suggestions: [],
      topNets: [],
    });
  }
}

if (!sheets.length) throw new Error('工程内没有可导出的原理图');
const primary = pickPrimarySheet(sheets);
if (!primary) {
  const detail = sheets.map(sheet => `${sheet.schematic}: ${sheet.error || `${sheet.components} 个器件`}`).join('；');
  throw new Error(`所有原理图导出的网表都没有器件，无法审查（${detail}）`);
}
const others = sheets.filter(sheet => sheet !== primary);
const outlet = others.filter(sheet => !sheet.error && sheet.components > 0);

const netlistText = primary.text;
const config = JSON.parse(readFileSync(resolve(configPath), 'utf8'));
const pcbDiffOptions = normalizePcbDiffOptions(config);
const audit = auditNetlist(netlistText, config);
if (outlet.length) {
  const list = outlet.map(sheet => `${sheet.schematic}（${sheet.components} 个器件）`).join('、');
  audit.limitation = `工程含 ${sheets.length} 份原理图，本次只审查 ${primary.schematic}（${primary.components} 个器件）；另有 ${list} 未纳入审查。${audit.limitation}`;
  if (audit.status === 'SUPPORTED_RULE_PASSED') audit.status = 'REVIEW_REQUIRED';
}

const pcbDiffs = pcbReports.map(pcb => {
  const text = pcbTexts.get(pcb.uuid);
  if (!text) {
    return {
      uuid: pcb.uuid,
      name: pcb.name,
      status: 'NOT_CHECKED',
      error: pcb.error || pcb.netlist.error || 'PCB 网表为空',
      findings: [],
      coverage: null,
    };
  }
  try {
    const diff = diffNetlists(primary.text, text, pcbDiffOptions);
    return { uuid: pcb.uuid, name: pcb.name, ...diff };
  } catch (error) {
    return { uuid: pcb.uuid, name: pcb.name, status: 'ERROR', error: String(error), findings: [], coverage: null };
  }
});
const pcbFindings = pcbDiffs.flatMap(diff => diff.findings.map(finding => ({ pcb: diff.name, ...finding })));

let overallStatus = audit.status;
if (pcbFindings.length) overallStatus = 'ISSUES_FOUND';
else if (pcbDiffs.some(diff => diff.status === 'ERROR' || diff.status === 'NOT_CHECKED')) {
  if (overallStatus === 'SUPPORTED_RULE_PASSED') overallStatus = 'REVIEW_REQUIRED';
}

const drcViolationsUnique = [];
{
  const seen = new Set();
  for (const page of work.pages) {
    for (const violation of page.violations || []) {
      const key = [violation.type, violation.rule, ...(violation.primitives || []).map((p) => p.primitiveId).sort()].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      drcViolationsUnique.push(violation);
    }
  }
}
const drcViolations = drcViolationsUnique.length;
const drcItems = drcViolationsUnique.reduce((n, v) => n + (v.primitives?.length || 0), 0);
const projectName = basename(resolve(project), '.eprj3');

const report = {
  generatedAt: new Date().toISOString(),
  source: { cli: CLI, projectPath: resolve(project), configPath: resolve(configPath) },
  project: { name: work.project, uuid: work.uuid, file: projectName },
  eda: {
    pcbEnumerationError: work.pcbEnumerationError || null,
    pcbFilesPresent: findPcbFiles(project).length,
    manifest: { pages: work.pages.map(p => p.page), pcbs: (work.pcbs || []).map(p => p.uuid) },
    pages: work.pages.map(({ name, page, ready, violations, error, schematic }) => ({ name, page, ready, violations, error, schematic })),
    drcViolations,
    drcItems,
    drcUnique: drcViolationsUnique,
    schematics: sheets.map(({ schematic, pageNames, name, size, components, nets, error }) => ({ schematic, pageNames, name, size, components, nets, error })),
    pcbs: pcbReports.map(({ uuid, name, itemType, ready, error, drc, netlist }) => ({ uuid, name, itemType, ready, error, drc, netlist })),
    pcbDrcViolations: pcbReports.reduce((n, pcb) => n + (pcb.drc?.totalCount || 0), 0),
    pcbDrcIncomplete: pcbReports.some(pcb => pcb.drc?.state === 'incomplete' || (pcb.drc?.failedItems || 0) > 0),
  },
  status: overallStatus,
  pcb: {
    diffs: pcbDiffs,
    findings: pcbFindings,
  },
  layout: {
    method: 'offline-epcb2-geometry',
    pcbs: layoutReports,
  },
  netlist: { name: primary.name, size: primary.size, sha256: createHash('sha256').update(netlistText).digest('hex'), schematic: primary.schematic, components: primary.components, nets: primary.nets },
  audit,
};
report.verdict = assessReview({ ...report, partialSchematic: outlet.length > 0 });
overallStatus = report.verdict.status;
report.status = overallStatus;
mkdirSync(dirname(resolve(outDir, `${projectName}.review.json`)), { recursive: true });
writeFileSync(resolve(outDir, `${projectName}.review.json`), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
if (dumpNetlists) {
  writeFileSync(resolve(outDir, `${projectName}-sch-0.enet`), netlistText, 'utf8');
  pcbReports.forEach((pcb, index) => {
    const text = pcbTexts.get(pcb.uuid);
    if (text) writeFileSync(resolve(outDir, `${projectName}-pcb-${index}.enet`), text, 'utf8');
  });
  console.log(`[review-project] 网表已落盘: ${resolve(outDir, `${projectName}-sch-0.enet`)}`);
}

const familyRows = Object.entries(audit.coverage.families.byFamily).sort((a, b) => b[1] - a[1]);
const pick = (object, keys) => {
  for (const key of keys) {
    if (object[key] !== undefined && object[key] !== null && object[key] !== '') return object[key];
  }
  return '';
};
const findingRows = audit.findings.map(f => [
  f.rule,
  `${f.component}.${f.pinName || f.pin}`,
  pick(f, ['signalNet', 'net', 'biasNet']),
  pick(f, ['voltage', 'pullupVoltage', 'biasVoltage']),
  pick(f, ['limit', 'highInputLimit', 'threshold']),
  pick(f, ['margin']),
  f.message,
]);
const checkRows = audit.coverage.interfaceChecks.map(c => [
  `${c.component}.${c.pinName}`, c.net, c.method, c.voltage ?? '-', c.limit, c.margin ?? '-', c.verdict || 'not-evaluated',
]);
const pcbRows = pcbReports.map(pcb => [
  pcb.name,
  pcb.drc?.state || 'not-run',
  pcb.drc?.totalCount ?? '-',
  pcb.drc?.failedItems ?? '-',
  pcb.netlist.components || '-',
  pcb.netlist.nets || '-',
  pcb.error || pcb.netlist.error || '',
]);
const pcbViolationRows = pcbReports.flatMap(pcb => (pcb.drc?.violations || []).map(v => [
  pcb.name,
  v.ruleName,
  v.errorType,
  v.layerIds?.join(',') || '',
  v.position ? `${v.position.x},${v.position.y}` : '',
  `${v.obj1} (${v.obj1Type})`,
  v.obj2 ? `${v.obj2} (${v.obj2Type})` : '',
  v.explanation,
]));
const pcbDiffRows = pcbDiffs.map(diff => [
  diff.name,
  diff.status,
  diff.coverage?.comparedPins ?? '-',
  diff.findings.length,
  (diff.skippedMechanical || []).map(entry => `${entry.designator}×${entry.instances}`).join(', ') || '-',
  diff.error || '',
]);
const pcbFindingRows = pcbFindings.map(finding => [
  finding.pcb,
  finding.rule,
  finding.component ? `${finding.component}.${finding.pin ?? ''}` : '',
  finding.schematicNet || '',
  finding.pcbNet || '',
  finding.message,
]);
const layoutRows = layoutReports.map(item => [
  item.file,
  item.components ?? 0,
  item.pads ?? 0,
  item.nets ?? 0,
  item.totalSignalLength === undefined ? '-' : Math.round(item.totalSignalLength),
  item.estimatedAfterSignalLength === undefined ? '-' : Math.round(item.estimatedAfterSignalLength),
  item.estimatedReduction === undefined ? '-' : Math.round(item.estimatedReduction),
  item.error || '',
]);
const layoutNetRows = layoutReports.flatMap(item => (item.topNets || []).map(net => [
  item.file,
  net.net,
  net.pads,
  Math.round(net.length),
  net.power ? '电源/地' : '信号',
]));
const layoutSuggestionRows = layoutReports.flatMap(item => (item.suggestions || []).map(suggestion => [
  item.file,
  suggestion.designator,
  suggestion.name || '',
  `${suggestion.x},${suggestion.y}`,
  `${suggestion.dx >= 0 ? '+' : ''}${suggestion.dx},${suggestion.dy >= 0 ? '+' : ''}${suggestion.dy}`,
  suggestion.pads,
  suggestion.nets.join(', '),
]));
const lines = [
  `# 接入审查报告：${work.project || projectName}`,
  '',
  `- 生成时间：${report.generatedAt}`,
  `- 工程：\`${resolve(project)}\``,
  `- 工程 UUID：\`${work.uuid}\``,
  `- 原理图：${sheets.length} 份 / ${work.pages.length} 个图页（失败 ${work.pages.filter(p => p.error).length}）`,
  `- 原理图 DRC：${drcViolations} 条违规 / ${drcItems} 个图元（同一工程级违规只计一次）`,
  `- PCB：${pcbReports.length} 块，PCB DRC ${pcbReports.reduce((n, pcb) => n + (pcb.drc?.totalCount || 0), 0)} 条${pcbReports.some(pcb => pcb.drc?.state === 'incomplete') ? '（结果不完整）' : ''}`,
  `- 审查用网表：${primary.name || '—'}，${primary.size} 字节，${primary.components} 个器件 / ${primary.nets} 个网络，SHA-256 \`${report.netlist.sha256}\``,
  `- PCB 网表一致性：${pcbDiffs.map(diff => `${diff.name} ${diff.status}${diff.findings.length ? `（${diff.findings.length} 条差异）` : ''}${(diff.skippedMechanical || []).length ? `（跳过机械重复位号 ${diff.skippedMechanical.map(entry => `${entry.designator}×${entry.instances}`).join(', ')}）` : ''}`).join('；') || '无 PCB'}`,
  `- 布局审查：${layoutReports.length ? layoutReports.map(item => `${item.file} ${item.components ?? 0} 器件 / 信号网络估算 ${item.totalSignalLength === undefined ? '-' : Math.round(item.totalSignalLength)} mil`).join('；') : '未找到 .epcb2'}`,
  `- 审查结论：**${overallStatus}**，发现 ${audit.findings.length} 条，待确认 ${audit.unverified.length} 条，PCB 差异 ${pcbFindings.length} 条`,
  '',
  '## 覆盖',
  '',
  table(['项目', '数值'], [
    ['器件总数', audit.coverage.components],
    ['本次审查', audit.coverage.reviewedComponents],
    ['跳过', audit.coverage.skippedComponents],
    ['有电气 profile', audit.coverage.modelledComponents.join(', ') || '无'],
    ['仅识别到族', audit.coverage.familyOnlyComponents.length],
    ['无引脚器件（不参与电气判定）', audit.coverage.componentsWithoutPins.join(', ') || '无'],
    ['接口引脚检查', audit.coverage.checkedInterfacePins],
    ['上拉路径', audit.coverage.checkedPullups],
    ['使能引脚', audit.coverage.checkedEnablePins],
    ['I²C 目标', audit.coverage.checkedI2cTargets],
  ]),
  '',
  `器件族分布：${familyRows.map(([family, count]) => `${family} ${count}`).join('，')}`,
  '',
  ...(sheets.length > 1 ? [
    '## 原理图与网表',
    '',
    table(['原理图', '图页', '网表字节', '器件', '网络', '是否审查'], sheets.map(sheet => [
      sheet.schematic, sheet.pageNames.join(' / '), sheet.size, sheet.components, sheet.nets,
      sheet === primary ? '是' : sheet.error ? `失败：${sheet.error}` : '否',
    ])),
    '',
  ] : []),
  ...(pcbReports.length ? [
    '## PCB 审查',
    '',
    table(['PCB', 'DRC 状态', '违规', '失败规则', '网表器件', '网表网络', '错误'], pcbRows),
    '',
    ...(pcbViolationRows.length ? [
      '### PCB DRC 明细',
      '',
      table(['PCB', '规则', '类型', '层', '位置 (mil)', '对象 1', '对象 2', '说明'], pcbViolationRows),
      '',
    ] : []),
    ...(pcbDiffs.length ? [
      '### PCB 网表一致性',
      '',
      table(['PCB', '结论', '比对引脚', '差异', '跳过的机械重复位号', '错误'], pcbDiffRows),
      '',
      ...(pcbDiffs.some(diff => (diff.skippedMechanical || []).length) ? [
        '跳过的机械重复位号是 config 里显式声明的安装孔/基准点：多个实例共用一个位号、且全部引脚都没有网络。只要有任意一个引脚接了网络，比对会直接报错而不是跳过。',
        '',
      ] : []),
      ...(pcbFindingRows.length ? [
        table(['PCB', '规则', '引脚', '原理图网络', 'PCB 网络', '说明'], pcbFindingRows),
        '',
      ] : []),
    ] : []),
  ] : []),
  ...(layoutReports.length ? [
    '## 布局审查（离线几何）',
    '',
    table(['PCB 文件', '器件', '焊盘', '网络', '信号网络估算 (mil)', '建议后估算 (mil)', '估算减少 (mil)', '错误'], layoutRows),
    '',
    ...(layoutNetRows.length ? [
      '### 最长连接网络',
      '',
      table(['PCB 文件', '网络', '焊盘', 'MST 长度 (mil)', '类型'], layoutNetRows),
      '',
    ] : []),
    ...(layoutSuggestionRows.length ? [
      '### 器件位移建议',
      '',
      table(['PCB 文件', '器件', '名称', '当前中心 (mil)', '建议位移 (mil)', '焊盘', '相关网络'], layoutSuggestionRows),
      '',
    ] : []),
    '说明：这是直接读 `.epcb2` 的离线几何分析，按焊盘位置估算最小连接长度；不是自动布局，也没有写回工程。位移建议未检查碰撞、keepout、连接器方向、安装孔和布线，应用前必须在 EDA 里逐项确认。',
    '',
  ] : []),
  '## 发现',
  '',
  findingRows.length ? table(['规则', '位置', '网络', '电压', '限值', '裕量', '说明'], findingRows) : '无。',
  '',
  '## 接口引脚计算',
  '',
  checkRows.length ? table(['引脚', '网络', '方法', '电压', '限值', '裕量', '结论'], checkRows) : '无。',
  '',
  '## 边界',
  '',
  audit.limitation,
  '',
  '## 复跑',
  '',
  '```bash',
  `node scripts/review-project.mjs "${resolve(project)}" "${resolve(configPath)}" ${outDir}`,
  '```',
  '',
];
writeFileSync(resolve(outDir, `${projectName}.review.md`), `${lines.join('\n')}\n`, 'utf8');

console.log(JSON.stringify({
  status: overallStatus,
  findings: audit.findings.length,
  unverified: audit.unverified.length,
  reviewed: audit.coverage.reviewedComponents,
  modelled: audit.coverage.modelledComponents.length,
  interfaceChecks: audit.coverage.checkedInterfacePins,
  drc: { violations: drcViolations, pages: work.pages.length },
  pcb: {
    count: pcbReports.length,
    drcViolations: pcbReports.reduce((n, pcb) => n + (pcb.drc?.totalCount || 0), 0),
    incomplete: pcbReports.some(pcb => pcb.drc?.state === 'incomplete' || (pcb.drc?.failedItems || 0) > 0),
    netlistFindings: pcbFindings.length,
  },
  layout: {
    pcbs: layoutReports.length,
    components: layoutReports.reduce((n, item) => n + (item.components || 0), 0),
    signalLength: Math.round(layoutReports.reduce((n, item) => n + (item.totalSignalLength || 0), 0)),
    estimatedReduction: Math.round(layoutReports.reduce((n, item) => n + (item.estimatedReduction || 0), 0)),
    suggestions: layoutReports.reduce((n, item) => n + (item.suggestions?.length || 0), 0),
  },
  json: resolve(outDir, `${projectName}.review.json`),
  markdown: resolve(outDir, `${projectName}.review.md`),
}, null, 2));
process.exitCode = overallStatus === 'ISSUES_FOUND' ? 2 : overallStatus === 'REVIEW_REQUIRED' ? 3 : 0;
