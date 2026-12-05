// 产品入口共用的只读诊断流程。原生工程只在经过摘要核对的副本上打开。
import { readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DiagnosisSession } from './diagnosis-session.mjs';
import { investigate, chatCompletionClient } from './investigation.mjs';
import { resolveProvider } from './model/providers.mjs';
import { SUPPORTED_RULES } from './audit.mjs';
import { ownOutput, acquireRunLock, copyVerified, directoryDigest, atomicJson, sha256 } from './project-snapshot.mjs';
import { closeSessionsFor } from './eda-write.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export function readInputJson(file) {
  if (/(?:credentials|secret|token)|^\.env(?:\.|$)/i.test(basename(file))) throw new Error('不读取凭据文件');
  if (statSync(file).size > 64 * 1024 * 1024) throw new Error('输入超过 64 MiB 上限');
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('输入不是合法 JSON；未回显原文件内容'); }
}

let nativeBusy = false;
async function nativeExport(project, config, output) {
  if (nativeBusy) throw new Error('已有原生工程检查在运行，请等待完成后重试');
  nativeBusy = true;
  try {
    const result = await new Promise((done, fail) => {
      const child = spawn(process.execPath, [join(ROOT, 'scripts/review-project.mjs'), project, config, output, '--dump-netlists'],
        { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = ''; let stderr = ''; let oversized = false; let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, 420000);
      const append = key => bytes => {
        if (key === 'out') stdout += bytes; else stderr += bytes;
        if (stdout.length + stderr.length > 4 * 1024 * 1024) { oversized = true; child.kill(); }
      };
      child.stdout.on('data', append('out')); child.stderr.on('data', append('err'));
      child.on('error', error => { clearTimeout(timer); fail(error); });
      child.on('close', code => { clearTimeout(timer); done({ code, stdout, stderr, oversized, timedOut }); });
    });
    if (result.timedOut || result.oversized || ![0, 2, 3].includes(result.code)) throw new Error(
      result.timedOut ? '原生检查超时，未形成完整结论' : result.oversized ? '原生检查输出超过上限' : `原生检查失败（退出 ${result.code}）：${result.stderr.slice(-1000)}`);
    const stem = basename(project, extname(project));
    return { report: readInputJson(join(output, `${stem}.review.json`)),
      netlist: readInputJson(join(output, `${stem}-sch-0.enet`)) };
  } finally { nativeBusy = false; closeSessionsFor(project); }
}

const escapeCell = value => String(value ?? '').replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
export function renderDiagnosis(result) {
  const report = result.report;
  const lines = ['# BoardGuard 工程诊断', '',
    `- 结论：${report.status}；退出码 ${result.exitCode}`,
    `- 调查方式：${result.investigation.status}；原件摘要未变化：${result.source.originalUnchanged}`,
    `- 器件 ${report.coverage.components}；网络 ${report.coverage.nets}；有参数依据的器件 ${report.coverage.profiled}`,
    `- 已核实约束问题 ${report.findings.length}；规则风险 ${report.ruleFindings.length}；待确认 ${report.unverified.length}。两类问题可能指向同一根因，不相加作为缺陷总数。`,
    '', '## 原生 EDA 检查', '', report.native ? `原理图 DRC ${report.native.schematicDrc} 条；PCB DRC ${report.native.pcbDrc} 条；原理图/PCB 连接差异 ${report.native.connectivity.length} 条。` : '本次未运行原生 DRC。',
    ...(report.native?.pcbViolations || []).map(v => `- ${escapeCell(v.ruleName)}：${escapeCell(v.obj1)} / ${escapeCell(v.obj2 || '')}；层 ${escapeCell(v.layerIds?.join(','))}；坐标 ${escapeCell(JSON.stringify(v.position))}；${escapeCell(v.explanation)}`),
    ...(report.native?.connectivity || []).map(f => `- ${escapeCell(f.rule)}：${escapeCell(`${f.component || ''}.${f.pin || ''}`)}；${escapeCell(JSON.stringify(f))}`),
    '', '## 已核实连接与参数约束', '', '| 证据 | 位置 | 观察与计算 |', '|---|---|---|',
    ...report.findings.map(p => `| ${p.id} | ${escapeCell(`${p.component}.${p.pin ?? ''}`)} | ${escapeCell(p.message)} ${escapeCell(p.computation ? JSON.stringify(p.computation) : JSON.stringify(p.observations))} |`),
    '', '## 规则风险', '', '| 位置 | 依据类型 | 观察 |', '|---|---|---|',
    ...report.ruleFindings.map(p => `| ${escapeCell(`${p.component}.${p.pin ?? ''}`)} | ${escapeCell(p.rule)} | ${escapeCell(p.message)} |`),
    '', '## 需要补充的证据', '',
    ...report.unverified.map(p => `- ${escapeCell(`${p.component || '工程'}.${p.pin ?? ''}`)}：${escapeCell(p.message)}`),
    ...report.configDraft.missingSupplies.map(p => `- 声明 ${escapeCell(p.net)} 的实际工作电压（${escapeCell(`${p.component}.${p.pin}`)}）；不能根据网名推定。`),
    '', '## 模型候选（尚未证实）', '',
    ...(result.investigation.final?.candidates || []).map(p => `- ${escapeCell(`${p.component}.${p.pin ?? ''}`)}：${escapeCell(p.reason)}；需要：${escapeCell(p.neededEvidence)}`),
    '', '## 适用范围', '', report.limitation,
    '没有器件参数或接口意图的接线只能留下待确认。仅凭网表不能判定实物焊接、固件驱动状态、热或 EMC。',
    result.source.native ? '原生检查与网表保存在 native/；原件没有交给 EDA 打开。' : '本次使用导出的连接数据，未运行原生 EDA DRC；不得当作整板放行。',
    result.investigation.status === 'LOCAL_ONLY' ? '本次未调用外部模型，不计作真实模型实测。' : '',
    '', '完整引脚事实、页表出处、计算条件、工具调用与检查缺口见 diagnosis.json；config-draft.json 仅为待核实配置。', ''];
  return lines.join('\n');
}

export async function diagnoseProject({ input, config = {}, outputDir, provider, maxRounds = 12, signal, onEvent } = {}) {
  if (!input) throw new Error('缺少工程或原生导出网表路径');
  const source = resolve(input); const native = extname(source).toLowerCase() === '.eprj3';
  if (!native && !['.json', '.enet'].includes(extname(source).toLowerCase())) throw new Error('只支持 .eprj3 或原生导出的 .json/.enet 网表');
  if (typeof config === 'string') config = readInputJson(resolve(config));
  const out = resolve(outputDir || join(ROOT, 'out/diagnosis', randomUUID()));
  const workspace = ownOutput(native ? dirname(source) : source, out);
  const unlock = acquireRunLock(workspace);
  let sourceBefore; let projectCopy;
  try {
    sourceBefore = native ? directoryDigest(dirname(source)) : sha256(readFileSync(source));
    let netlist; let nativeReview = null;
    if (signal?.aborted) throw new Error('诊断已取消');
    if (native) {
      workspace.clear('project'); workspace.clear('native');
      const copyDir = workspace.child('project'); copyVerified(dirname(source), copyDir, sourceBefore);
      projectCopy = join(copyDir, basename(source));
      mkdirSync(workspace.child('native'), { recursive: true });
      // 导出阶段也保留完整原生 DRC；未给规则时先以已支持规则获取原生报告。
      const nativeConfig = { ...config, rules: config.rules?.length ? config.rules : SUPPORTED_RULES };
      atomicJson(workspace.child('native-config.json'), nativeConfig);
      const exported = await nativeExport(projectCopy, workspace.child('native-config.json'), workspace.child('native'));
      netlist = exported.netlist; nativeReview = exported.report;
    } else netlist = readInputJson(source);
    const session = new DiagnosisSession(netlist, { config });
    if (nativeReview) session.nativeReview = { ...nativeReview, audit: session.audit };
    session.sweep();
    let investigation = { status: 'LOCAL_ONLY', completed: false, final: null, events: [], toolCalls: 0 };
    if (provider) {
      const settings = resolveProvider(provider);
      if (!settings.configured) investigation = { ...investigation, status: 'MODEL_NOT_CONFIGURED', missing: settings.missing };
      else investigation = await investigate(session, { complete: chatCompletionClient(settings), maxRounds, signal, onEvent });
    }
    const originalUnchanged = sourceBefore === (native ? directoryDigest(dirname(source)) : sha256(readFileSync(source)));
    if (!originalUnchanged) throw new Error('原件在诊断期间变化，本次结果不能绑定该原件');
    const report = session.report();
    const incompleteModel = !['LOCAL_ONLY', 'COMPLETED'].includes(investigation.status);
    const result = { schemaVersion: 1, generatedAt: new Date().toISOString(),
      source: { native, sha256: sourceBefore, originalUnchanged },
      exitCode: report.exitCode === 2 ? 2 : incompleteModel ? 3 : report.exitCode,
      report, investigation: { ...investigation, report: undefined },
      privacy: { modelRequested: !!provider, sentToModel: investigation.requestsAttempted > 0,
        content: provider ? '所选模型将接收完整器件清单、网络名称、配置及所查询连接；不发送原生文件/PDF或凭据。' : '本次仅本地处理。' } };
    atomicJson(workspace.child('diagnosis.json'), result);
    atomicJson(workspace.child('config-draft.json'), report.configDraft);
    writeFileSync(workspace.child('diagnosis.md'), renderDiagnosis(result), 'utf8');
    return { session, result, outputDir: out };
  } finally { if (projectCopy) closeSessionsFor(projectCopy); unlock(); }
}
