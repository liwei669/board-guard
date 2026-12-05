#!/usr/bin/env node
/**
 * agent-run.mjs —— 有界修复：找到问题 → 总结 → 出修改建议 → 人确认后才改
 *
 * 默认只出方案（plan）：审查后把问题、修改建议、依据、复检要求写成 repair-plan.json /
 * repair-plan.md，一个字节都不写；人确认后加 --apply <方案> 才执行修改。
 * 权限在人：自查（只看方案）还是自动修复，由人显式选择，不是脚本自作主张。
 *
 * 执行边界（必须同时成立才允许动手）：
 *   1. 只有 src/audit.mjs 已经给出确定性修复提案（proposals）的发现才会被选中；
 *      没有提案的发现一律不动，报告里写「需人工/模型」。
 *   2. 只改副本：整目录复制到 out/agent-run/<时间戳>/project，原工程用 SHA-256
 *      清单前后对账，确保一个字节都没动。
 *   3. 每步都要过闸门：目标发现消失、没有新电气发现、网表只动了提案那一个引脚、
 *      原理图/PCB DRC 不增、PCB 差异只出现在刚修的引脚上。任一项不过立即回滚。
 *   4. 只做「改某个引脚的网络名」这一类写回（换一根导线的网络名），不新增器件、
 *      不改拓扑；PCB 不同步，差异在报告里单列。
 *
 * 用法：
 *   node scripts/agent-run.mjs <工程.eprj3> <config.json> [选项]              # 默认：只出方案
 *   node scripts/agent-run.mjs <工程.eprj3> <config.json> --apply <方案>     # 人确认后执行
 *
 * 选项：
 *   --out <目录>       输出目录，默认 out/agent-run/<yyyyMMdd-HHmmss>
 *   --max-steps <n>    最多尝试修几个发现，默认 3
 *   --apply <方案>     执行 repair-plan.json；会核对工程与配置的 SHA-256，对不上就拒绝
 *   --plan-only        显式只出方案（默认行为）
 *   --dry-run          旧参数，等同于 --plan-only
 *
 * 退出码：0 = 方案已生成 / 自力修完（电气发现 0）；2 = 修了但仍剩发现（无提案/到上限/待确认）；
 *         3 = 没有可自动修项 / 需人工确认；4 = 闸门拒绝、写回失败或方案失效，已回滚；1 = 执行失败。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { changePinNet, closeSessionsFor } from '../src/eda-write.mjs';
import { evaluateGate, findingKey, findingLocation, pinNetDelta, selectCandidates, stepReportRow } from '../src/agent-loop.mjs';
import { buildRepairPlan, renderRepairPlanMarkdown, verifyPlan, sealRepairPlan } from '../src/repair-plan.mjs';
import { fileManifest as hashManifest, manifestDigest, assertDisjoint, ownOutput,
  copyVerified, acquireRunLock, recoverPending, runTransaction, atomicJson } from '../src/project-snapshot.mjs';

const EXIT = { SOLVED: 0, FAILED: 1, PARTIAL: 2, REVIEW_REQUIRED: 3, NO_AUTO_FIX: 3, REJECTED: 4 };
const REVIEW_SCRIPT = resolve(import.meta.dirname, 'review-project.mjs');

function parseArgs(argv) {
  const args = { project: null, config: null, out: null, maxSteps: 3, dryRun: false, planOnly: false, apply: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') { args.help = true; continue; }
    if (!token.startsWith('--')) {
      if (!args.project) args.project = token;
      else if (!args.config) args.config = token;
      else throw new Error(`多余的参数：${token}`);
      continue;
    }
    const key = token.slice(2);
    if (key === 'dry-run') { args.dryRun = true; args.planOnly = true; continue; }
    if (key === 'plan-only') { args.planOnly = true; continue; }
    if (key === 'apply') { args.apply = argv[i + 1]; i += 1; if (!args.apply) throw new Error('--apply 需要方案文件路径'); continue; }
    if (key === 'out') { args.out = argv[i + 1]; i += 1; continue; }
    if (key === 'max-steps') { args.maxSteps = Number(argv[i + 1]); i += 1; continue; }
    throw new Error(`未知选项：${token}`);
  }
  return args;
}

function usage() {
  return [
    'usage: node scripts/agent-run.mjs <project.eprj3> <config.json> [--out dir] [--max-steps 3]',
    '       node scripts/agent-run.mjs <project.eprj3> <config.json> --apply <repair-plan.json>',
    '默认只出修复方案（不写工程）；确认方案后用 --apply 执行。',
  ].join('\n');
}

function timestamp() {
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function manifestsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

/** 两个目录之间真正被写回改动的文件（相对路径 + 前后 SHA-256）。 */
function changedFiles(beforeDir, afterDir) {
  const before = hashManifest(beforeDir);
  const after = hashManifest(afterDir);
  const changes = [];
  for (const [path, hash] of after) {
    if (before.get(path) !== hash) changes.push({ path, beforeSha256: before.get(path) ?? null, afterSha256: hash });
  }
  for (const [path, hash] of before) {
    if (!after.has(path)) changes.push({ path, beforeSha256: hash, afterSha256: null });
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}

function runReview(projectCopy, configAbs, stepDir, profileFile) {
  const result = spawnSync(process.execPath, [REVIEW_SCRIPT, projectCopy, configAbs, stepDir, '--dump-netlists'], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, BOARDGUARD_PROFILES: profileFile },
    timeout: 420000,
  });
  const exitCode = result.status;
  if (![0, 2, 3].includes(exitCode)) {
    throw new Error(`审查失败（退出码 ${exitCode}）：${(result.stderr || '').slice(0, 1500) || (result.stdout || '').slice(0, 1500)}`);
  }
  const name = basename(projectCopy, '.eprj3');
  const reportPath = join(stepDir, `${name}.review.json`);
  if (!existsSync(reportPath)) throw new Error(`审查没有写出报告：${reportPath}`);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const enetPath = join(stepDir, `${name}-sch-0.enet`);
  const enet = existsSync(enetPath) ? readFileSync(enetPath, 'utf8') : null;
  return { report, enet, exitCode, dir: stepDir, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function summarize(report) {
  const audit = report?.audit || {};
  return {
    status: report?.status ?? null,
    limitation: audit.limitation || null,
    findings: (audit.findings || []).length,
    unverified: (audit.unverified || []).length,
    proposals: (audit.proposals || []).length,
    drc: { violations: report?.eda?.drcViolations ?? null, items: report?.eda?.drcItems ?? null },
    pcbDrc: { violations: report?.eda?.pcbDrcViolations ?? null, incomplete: !!report?.eda?.pcbDrcIncomplete },
    pcbFindings: (report?.pcb?.findings || []).length,
    pcbDiffs: (report?.pcb?.diffs || []).map(diff => ({ name: diff.name || diff.uuid || null, status: diff.status || null, error: diff.error || null })),
    findingKeys: (audit.findings || []).map(findingKey),
  };
}

function mdTable(header, rows) {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${row.join(' | ')} |`),
  ].join('\n');
}

function renderMarkdown(result) {
  const { project, config, outDir, projectCopy, maxSteps, dryRun, stopReason, exitCode, steps, final, candidates, originalUnchanged } = result;
  const lines = [
    `# 有界自主修复闭环报告：${basename(project, '.eprj3')}`,
    '',
    `- 生成时间：${result.generatedAt}`,
    `- 工程：\`${resolve(project)}\``,
    `- 配置：\`${resolve(config)}\``,
    `- 副本：\`${projectCopy}\``,
    `- 原工程逐文件 SHA-256 前后一致：**${originalUnchanged ? '是' : '否（禁止继续，报告无效）'}**`,
    `- 上限：最多 ${maxSteps} 步${dryRun ? '（--dry-run，未写回）' : ''}`,
    '',
    '## 结论',
    '',
    mdTable(['项', '值'], [
      ['停止原因', `\`${stopReason}\``],
      ['退出码', String(exitCode)],
      ['最终审查状态', `\`${final.status}\``],
      ['自动修复并保留的步数', String(steps.filter(step => step.accepted).length)],
      ['最终电气发现', String(final.findings)],
      ['最终待确认', String(final.unverified)],
      ['最终原理图 DRC', `${final.drc.violations} 条 / ${final.drc.items} 个图元`],
      ['最终 PCB 差异', `${final.pcbFindings} 条（其中 ${final.pcbPendingSync.length} 条落在本次修复的引脚上；其余 ${final.pcbPreExisting ?? 0} 条是修复前就存在的）`],
      ['原工程是否被改动', originalUnchanged ? '否（逐文件哈希一致）' : '是（异常）'],
    ]),
    '',
  ];
  if (stopReason === 'SOLVED' && final.status === 'REVIEW_REQUIRED') {
    const unverifiedPcb = (final.pcbDiffs || []).filter(diff => diff.status === 'ERROR' || diff.status === 'NOT_CHECKED');
    let reason = final.limitation || '工程存在未纳入本次审查的内容';
    if (!/^工程含/.test(reason) && unverifiedPcb.length) {
      reason = `PCB 网表没有参与核对（${unverifiedPcb.map(diff => `${diff.name || 'PCB'}：${diff.error || diff.status}`).join('；')}）`;
    }
    lines.push(`> 注：电气发现与待确认都已为 0，但审查报告仍标记 \`REVIEW_REQUIRED\`。原因：${reason}。这一步只说明「没有可自动修的问题了」，不等于整份工程通过审查。`, '');
  }

  if (dryRun) {
    lines.push('## 可自动修项（dry-run，未写回）', '');
    if (!candidates.length) lines.push('没有可自动修项。');
    else {
      lines.push(mdTable(['#', '规则', '发现位置', '动作', '理由'], candidates.map((candidate, index) => [
        index + 1,
        candidate.finding.rule,
        `${findingLocation(candidate.finding)}`,
        `${candidate.action.designator}.${candidate.action.pin} ${candidate.action.fromNet} → ${candidate.action.toNet}`,
        candidate.finding.message,
      ])));
      lines.push('');
    }
  }

  if (steps.length) {
    lines.push('## 每一步', '');
    lines.push(mdTable(['步', '发现', '动作', '网表差异', '原理图 DRC', 'PCB DRC', '结果'], steps.map(stepReportRow)));
    lines.push('');
    for (const step of steps) {
      lines.push(`### 第 ${step.index} 步：${step.candidate.finding.rule} @ ${findingLocation(step.candidate.finding)}`, '');
      lines.push(mdTable(['项', '值'], [
        ['动作', `${step.candidate.action.designator}.${step.candidate.action.pin}：\`${step.candidate.action.fromNet}\` → \`${step.candidate.action.toNet}\``],
        ['理由', step.candidate.finding.message || ''],
        ['写回方式', step.writeback?.mode === 'reattach'
          ? `改接网络（原网络由电源符号决定，旧导线无显式网络名）`
          : `改网络名（导线自带显式网络名 \`${step.writeback?.wire?.net || '?'}\`）`],
        ['写回页/引脚', `${step.writeback?.page || '?'} / ${step.writeback?.pinNumber || '?'}`],
        ['删除导线', `\`${step.writeback?.removed || step.writeback?.wire?.id || '?'}\`（原网络 ${step.writeback?.wire?.net ? `\`${step.writeback.wire.net}\`` : '无显式网络名'}）`],
        ['新导线', `\`${step.writeback?.added?.primitiveId || '?'}\`（网络 \`${step.writeback?.added?.net || '?'}\`）`],
        ['保存/落盘', `saved=${step.writeback?.saved}，persisted=${JSON.stringify(step.writeback?.persisted)}`],
        ['快照（回滚点）', getValue(step.snapshotPath)],
        ['闸门', step.gate.passed ? '全过' : `不过：${step.gate.reasons.join('；')}`],
        ['结果', step.accepted ? '保留' : '已回滚'],
      ]));
      lines.push('');
      if (step.changedFiles?.length) {
        lines.push('写回实际改动的文件（前后 SHA-256）：', '');
        lines.push(mdTable(['文件', '改前', '改后'], step.changedFiles.map(file => [
          `\`${file.path}\``,
          file.beforeSha256 ? `\`${file.beforeSha256.slice(0, 16)}…\`` : '（不存在）',
          file.afterSha256 ? `\`${file.afterSha256.slice(0, 16)}…\`` : '（已删除）',
        ])));
        lines.push('');
      }
      const check = name => step.gate?.checks?.[name];
      const mark = name => (check(name)?.ok ? '过' : '不过');
      lines.push(mdTable(['闸门项', '结果', '说明'], [
        ['目标发现消失', mark('targetFindingRemoved'), check('targetFindingRemoved')?.target ?? '—'],
        ['没有新发现', mark('noNewFindings'), check('noNewFindings')?.newFindings?.join(', ') || '无'],
        ['网表只动该引脚', mark('netlistDelta'), JSON.stringify(check('netlistDelta')?.actual ?? [])],
        ['原理图 DRC 不增', mark('schematicDrcNotWorse'), `${JSON.stringify(check('schematicDrcNotWorse')?.before ?? null)} → ${JSON.stringify(check('schematicDrcNotWorse')?.after ?? null)}`],
        ['PCB DRC 不增', mark('pcbDrcNotWorse'), `${JSON.stringify(check('pcbDrcNotWorse')?.before ?? null)} → ${JSON.stringify(check('pcbDrcNotWorse')?.after ?? null)}`],
        ['PCB 差异仅在预期引脚', mark('pcbDiffOnlyExpectedPins'), check('pcbDiffOnlyExpectedPins')?.newPcbFindings?.join(', ') || '无'],
      ]));
      lines.push('');
    }
  }

  lines.push('## PCB 待同步（本轮只改原理图）', '');
  if (!final.pcbPendingSync.length) lines.push('无。本次修复没有引入原理图与 PCB 的引脚差异。');
  else {
    lines.push(mdTable(['位号.引脚', '原理图网络', 'PCB 网络', '规则'], final.pcbPendingSync.map(item => [
      item.key, item.schematicNet ?? '-', item.pcbNet ?? '-', item.rule,
    ])));
    lines.push('', '这些差异是「原理图已改、PCB 还没同步」的预期结果，不是新缺陷；要同步需要执行 PCB 的 importChanges 并重铺铜，本脚本不做。');
  }
  lines.push('');

  lines.push('## 边界与复现', '');
  lines.push('- 只修 `src/audit.mjs` 给出确定性修复提案的发现；没有提案的发现不猜、不动。');
  lines.push('- 只改副本；原工程逐文件 SHA-256 前后对账，不一致则整份报告作废。');
  lines.push('- 每一步都要过闸门，不过就回滚到该步快照；回滚后的副本与改之前逐字节一致。');
  lines.push('- 只做「改网络名 / 改接网络」这一类单引脚修复，不新增器件、不改拓扑、不碰 PCB。');
  lines.push('');
  lines.push('### 停止原因与退出码', '');
  lines.push(mdTable(['停止原因', '退出码', '含义'], [
    ['`SOLVED`', '0', '可自动修的发现都修完，最终电气发现 0、待确认 0'],
    ['`REVIEW_REQUIRED`', '3', '电气发现 0，但还有待确认项，交人工复核，不猜'],
    ['`NO_AUTO_FIX`', '3', '还有发现但没有确定性修复提案，不猜、不动'],
    ['`LIMIT_REACHED`', '2', '达到 --max-steps 上限，剩下留给人/模型'],
    ['`GATE_REJECTED` / `WRITEBACK_FAILED`', '4', '写回或闸门失败，已回滚到该步快照'],
    ['`DRY_RUN`', '0', '只列出候选，不写工程'],
    ['执行异常', '1', '工程/配置打不开、审查或写回进程异常'],
  ]));
  lines.push('');
  lines.push('');
  lines.push('```powershell');
  lines.push(`node scripts/agent-run.mjs "${resolve(project)}" "${resolve(config)}" --out "${outDir}" --max-steps ${maxSteps}`);
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

function getValue(value) {
  return value ? `\`${value}\`` : '—';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return 0;
  }
  if (!args.project || !args.config) {
    console.error(usage());
    return EXIT.FAILED;
  }
  const projectAbs = resolve(args.project);
  const configAbs = resolve(args.config);
  for (const [label, path] of [['工程', projectAbs], ['配置', configAbs]]) {
    if (!existsSync(path)) {
      console.error(`${label}不存在：${path}`);
      return EXIT.FAILED;
    }
  }
  if (!Number.isInteger(args.maxSteps) || args.maxSteps < 1) {
    console.error('--max-steps 必须是正整数');
    return EXIT.FAILED;
  }

  const outDir = resolve(args.out || join('out', 'agent-run', timestamp()));
  const projectRoot = dirname(projectAbs);
  const projectDir = join(outDir, 'project');
  const projectCopy = join(projectDir, basename(projectAbs));
  assertDisjoint(projectRoot, outDir);

  const originalManifest = hashManifest(projectRoot);
  const originalManifestDigest = manifestDigest(originalManifest);
  const configDigest = sha256(readFileSync(configAbs));
  const profilePath = resolve(import.meta.dirname, '../profiles/parts.json');
  const profileBytes = readFileSync(profilePath);
  const profileDigest = sha256(profileBytes);
  const runtimeDigest = () => sha256(JSON.stringify([process.version,
    ...['src', 'scripts'].map(dir => [dir, manifestDigest(hashManifest(resolve(import.meta.dirname, '..', dir)))])]));
  const runtimeFingerprint = runtimeDigest();

  // 人确认过才允许进入写回路径：先校验方案文件本身，再决定是否复制/开工程。
  // 方案与当前工程/配置对不上就立刻失败，连副本都不复制。
  let plan = null;
  let planPath = null;
  const approved = new Set();
  const approvedActions = new Map();
  if (args.apply) {
    planPath = resolve(args.apply);
    if (!existsSync(planPath)) { console.error(`方案文件不存在：${planPath}`); return EXIT.FAILED; }
    try {
      plan = JSON.parse(readFileSync(planPath, 'utf8'));
    } catch (error) {
      console.error(`方案文件解析失败：${error?.message || error}`);
      return EXIT.FAILED;
    }
    const problems = verifyPlan(plan, { projectManifestDigest: originalManifestDigest, configSha256: configDigest,
      profileSha256: profileDigest, runtimeFingerprint });
    if (problems.length) { console.error(`方案不可用（未执行任何修改）：${problems.join('；')}`); return EXIT.FAILED; }
    if (!plan.steps.length) { console.error('方案里没有可执行的修改，未执行'); return EXIT.FAILED; }
    for (const step of plan.steps) {
      approved.add(step.findingKey);
      approvedActions.set(step.findingKey, step.action);
    }
    console.log(`[agent-run] 已确认方案：批准 ${plan.steps.length} 条修改`);
  }

  const steps = [];
  const allowedPins = [];
  let report = null;
  let netlist = null;
  let stopReason = null;
  let exitCode = EXIT.FAILED;
  let candidates = [];
  let unlock = null;
  let workspace = null;
  let recovery = null;
  let configSnapshot = null;
  let profileSnapshot = null;

  try {
    workspace = ownOutput(projectRoot, outDir);
    unlock = acquireRunLock(workspace);
    closeSessionsFor(projectCopy);
    recovery = recoverPending(workspace);
    workspace.clear('project');
    copyVerified(projectRoot, projectDir, originalManifestDigest);
    configSnapshot = workspace.child('context', 'config.json');
    profileSnapshot = workspace.child('context', 'parts.json');
    mkdirSync(dirname(configSnapshot), { recursive: true });
    writeFileSync(configSnapshot, readFileSync(configAbs));
    writeFileSync(profileSnapshot, profileBytes);
    const contextValid = () => {
      if (sha256(readFileSync(configSnapshot)) !== configDigest || sha256(readFileSync(profileSnapshot)) !== profileDigest)
        throw new Error('运行配置或 profile 快照已变化');
      if (runtimeDigest() !== runtimeFingerprint) throw new Error('执行期间运行内核发生变化，停止写回');
    };
    contextValid();
    workspace.clear('review-0');
    const first = runReview(projectCopy, configSnapshot, join(outDir, 'review-0'), profileSnapshot);
    report = first.report;
    netlist = first.enet;
    candidates = selectCandidates(report);
    console.log(`[agent-run] 初始审查：发现 ${report.audit.findings.length} 条，可自动修 ${candidates.length} 条`);

    const mode = args.apply ? 'apply' : 'plan';

    if (mode === 'plan') {
      plan = buildRepairPlan({
        project: projectAbs,
        config: configAbs,
        projectManifestDigest: originalManifestDigest,
        configSha256: configDigest,
        profileSha256: profileDigest,
        runtimeFingerprint,
        report,
        candidates,
      });
      planPath = join(outDir, 'repair-plan.json');
      plan.applyHint = `node scripts/agent-run.mjs "${projectAbs}" "${configAbs}" --out "${outDir}" --apply "${planPath}"`;
      sealRepairPlan(plan);
      writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
      writeFileSync(join(outDir, 'repair-plan.md'), renderRepairPlanMarkdown(plan), 'utf8');
      console.log(`[agent-run] 方案已生成：可自动修 ${plan.summary.autoFixable} 条，需人工 ${plan.summary.needsHuman} 条；工程未修改`);
      console.log(`[agent-run] 确认后执行：node scripts/agent-run.mjs "${projectAbs}" "${configAbs}" --out "${outDir}" --apply "${planPath}"`);
      stopReason = 'PLAN_READY';
    } else {
      console.log('[agent-run] 方案校验通过，开始执行');
      atomicJson(workspace.child('approval.json'), { planHash: plan.planHash, method: 'explicit-cli-apply',
        approvedAt: new Date().toISOString(), steps: [...approved], projectManifestDigest: originalManifestDigest,
        configSha256: configDigest, profileSha256: profileDigest, runtimeFingerprint });

      for (let index = 0; index < args.maxSteps; index += 1) {
        candidates = selectCandidates(report).filter(candidate => approved.has(candidate.findingKey));
        if (!candidates.length) break;
        const candidate = candidates[0];
        const planned = approvedActions.get(candidate.findingKey);
        const sameAction = planned
          && planned.designator === candidate.action.designator
          && String(planned.pin) === String(candidate.action.pin)
          && planned.fromNet === candidate.action.fromNet
          && planned.toNet === candidate.action.toNet;
        if (!sameAction) {
          stopReason = 'PLAN_MISMATCH';
          console.error(`[agent-run] 候选与已批准方案不一致：${candidate.findingKey}，停止执行（未写回）`);
          break;
        }
        const stepIndex = index + 1;
        const snapshotPath = join(outDir, 'snapshots', `step-${stepIndex}`);
        workspace.clear('snapshots', `step-${stepIndex}`);
        workspace.clear(`review-${stepIndex}`);
        const transaction = runTransaction({ workspace, projectDir, snapshotDir: snapshotPath, index: stepIndex,
          write: () => { contextValid(); return changePinNet(projectCopy, candidate.action); },
          review: () => { contextValid(); return runReview(projectCopy, configSnapshot, join(outDir, `review-${stepIndex}`), profileSnapshot); },
          validate: after => evaluateGate({ beforeReport: report, afterReport: after.report, candidate,
            beforeNetlist: netlist, afterNetlist: after.enet, allowedPins }),
        });
        const after = transaction.after;
        const step = { index: stepIndex, candidate, snapshotPath, accepted: transaction.accepted,
          writeback: transaction.writeback || null, gate: transaction.gate, writebackError: transaction.error || null,
          after: after ? summarize(after.report) : null,
          netlistDelta: after?.enet && netlist ? pinNetDelta(netlist, after.enet) : [], snapshotDigest: transaction.snapshotDigest };
        steps.push(step);

        if (!transaction.accepted) {
          stopReason = transaction.error ? 'POST_WRITE_ERROR' : 'GATE_REJECTED';
          break;
        }

        step.accepted = true;
        step.changedFiles = changedFiles(snapshotPath, projectDir);
        allowedPins.push({ component: candidate.action.designator, pin: String(candidate.action.pin) });
        report = after.report;
        netlist = after.enet;
        console.log(`[agent-run] 第 ${stepIndex} 步保留：${candidate.finding.rule} → ${candidate.action.designator}.${candidate.action.pin} ${candidate.action.fromNet}→${candidate.action.toNet}；剩余发现 ${report.audit.findings.length} 条`);
      }

      const remainingAll = selectCandidates(report);
      candidates = remainingAll.filter(candidate => approved.has(candidate.findingKey));
      if (!stopReason) {
        if (report.audit.findings.length === 0) stopReason = report.status === 'ISSUES_FOUND' ? 'BOARD_ISSUES_REMAIN'
          : report.status !== 'SUPPORTED_RULE_PASSED' || (report.audit.unverified || []).length ? 'REVIEW_REQUIRED' : 'SOLVED';
        else if (candidates.length) stopReason = 'LIMIT_REACHED';
        else if (remainingAll.length) stopReason = 'AWAITING_APPROVAL';
        else stopReason = 'NO_AUTO_FIX';
      }
    }

    const originalUnchanged = manifestsEqual(originalManifest, hashManifest(projectRoot));
    const finalReport = report;
    const pcbFindings = finalReport.pcb?.findings || [];
    const allowedKeys = new Set(allowedPins.map(pin => `${pin.component}.${pin.pin}`));
    const pcbPendingSync = pcbFindings
      .filter(finding => allowedKeys.has(`${finding.component}.${finding.pin}`))
      .map(finding => ({
        key: `${finding.component}.${finding.pin}`,
        rule: finding.rule,
        schematicNet: finding.schematicNet,
        pcbNet: finding.pcbNet,
      }));
    const final = {
      ...summarize(finalReport),
      pcbPendingSync,
      pcbPreExisting: pcbFindings.length - pcbPendingSync.length,
    };
    const result = {
      generatedAt: new Date().toISOString(),
      project: projectAbs,
      config: configAbs,
      outDir,
      projectCopy,
      maxSteps: args.maxSteps,
      dryRun: args.dryRun,
      mode,
      planPath,
      approvedSteps: planPath ? plan?.steps?.length ?? 0 : 0,
      stopReason,
      exitCode: null,
      originalUnchanged,
      recovery,
      planHash: plan?.planHash || null,
      profileSha256: profileDigest,
      runtimeFingerprint,
      autonomy: { goal: '把这块板上确定性内核能自动修的发现修完并逐项复检', maxSteps: args.maxSteps, stepsTaken: steps.length, stepsAccepted: steps.filter(step => step.accepted).length },
      initial: summarize(first.report),
      candidates: candidates.map(candidate => ({
        finding: candidate.finding,
        findingKey: candidate.findingKey,
        action: candidate.action,
      })),
      steps: steps.map(step => ({
        index: step.index,
        candidate: {
          finding: step.candidate.finding,
          findingKey: step.candidate.findingKey,
          action: step.candidate.action,
        },
        snapshotPath: step.snapshotPath,
        writeback: step.writeback,
        writebackError: step.writebackError || null,
        netlistDelta: step.netlistDelta || [],
        changedFiles: step.changedFiles || [],
        gate: step.gate,
        accepted: step.accepted,
        after: step.after || null,
      })),
      final,
    };

    if (!originalUnchanged) {
      console.error('[agent-run] 原工程文件发生了变化，报告作废');
      exitCode = EXIT.FAILED;
    } else if (stopReason === 'SOLVED') exitCode = EXIT.SOLVED;
    else if (stopReason === 'REVIEW_REQUIRED') exitCode = EXIT.REVIEW_REQUIRED;
    else if (stopReason === 'NO_AUTO_FIX') exitCode = steps.some(step => step.accepted) ? EXIT.PARTIAL : EXIT.NO_AUTO_FIX;
    else if (stopReason === 'LIMIT_REACHED') exitCode = EXIT.PARTIAL;
    else if (stopReason === 'BOARD_ISSUES_REMAIN') exitCode = EXIT.PARTIAL;
    else if (stopReason === 'GATE_REJECTED' || stopReason === 'WRITEBACK_FAILED') exitCode = EXIT.REJECTED;
    else if (stopReason === 'PLAN_READY' || stopReason === 'DRY_RUN') exitCode = EXIT.SOLVED;
    else if (stopReason === 'AWAITING_APPROVAL') exitCode = steps.some(step => step.accepted) ? EXIT.PARTIAL : EXIT.REVIEW_REQUIRED;
    else if (stopReason === 'PLAN_MISMATCH' || stopReason === 'POST_WRITE_ERROR') exitCode = EXIT.REJECTED;

    result.exitCode = exitCode;
    writeFileSync(join(outDir, 'agent-run.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    writeFileSync(join(outDir, 'agent-run.md'), `${renderMarkdown(result)}\n`, 'utf8');

    console.log(JSON.stringify({
      stopReason,
      exitCode,
      stepsTaken: result.autonomy.stepsTaken,
      stepsAccepted: result.autonomy.stepsAccepted,
      finalFindings: final.findings,
      finalUnverified: final.unverified,
      pcbPendingSync: final.pcbPendingSync,
      originalUnchanged,
      json: join(outDir, 'agent-run.json'),
      markdown: join(outDir, 'agent-run.md'),
    }, null, 2));
    return exitCode;
  } catch (error) {
    console.error(`[agent-run] 失败：${error?.message || error}`);
    if (process.env.AGENT_RUN_DEBUG) console.error(error?.stack || error);
    return EXIT.FAILED;
  } finally {
    try { closeSessionsFor(projectCopy); } catch { /* 忽略 */ }
    if (unlock) unlock();
  }
}

try { process.exitCode = main(); }
catch (error) { console.error(`[agent-run] 失败：${error.message}`); process.exitCode = EXIT.FAILED; }
