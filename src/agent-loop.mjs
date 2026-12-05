/**
 * agent-loop.mjs —— 有界自主修复闭环的纯逻辑部分（不启动 EDA、不写文件）
 *
 * 判定链：审查报告 → 挑出「确定性内核已经给出修复提案」的发现 → 改完再审查 →
 * 逐项闸门（目标发现消失、没有新发现、网表只动了提案那一个引脚、DRC 不增、
 * PCB 差异只出现在刚修的引脚上）→ 全过才算这一步成立。
 *
 * 这里刻意只做三件事的判定与记录；真正的打开/写回/复检由 scripts/agent-run.mjs
 * 调 EDA 完成。纯函数便于离线测试，也避免测试因为 EDA 不在场而跳过。
 *
 * 边界（写进文档，不要靠读代码猜）：
 * - 只有 audit 产出 proposals 的发现才可自动修；没有提案的一律不猜、不动。
 * - 每次只改一个引脚的网络：导线有显式网络名就按同一线段改名；没有显式网络名
 *   （网络由电源符号决定）就断开旧符号、保留一小段并命名成目标网络。
 * - 闸门不过就回滚，回滚后的状态与改之前逐字节一致。
 */

import { normalizeNetlist, assertExpectedPinChange, netlistFingerprint } from './audit.mjs';
import { uncertaintyKey, inspectionProblems, drcDelta } from './review-result.mjs';

export const AGENT_STOP_REASONS = [
  'SOLVED',           // 可自动修的都修完，电气发现 0、待确认 0
  'REVIEW_REQUIRED',  // 电气发现 0，但还有待确认项，交人工
  'NO_AUTO_FIX',      // 还有发现，但没有确定性提案，不猜
  'LIMIT_REACHED',    // 达到 --max-steps 上限，剩下的留给人/模型
  'GATE_REJECTED',    // 改完闸门不过，已回滚
  'WRITEBACK_FAILED', // EDA 写回失败，已回滚
  'DRY_RUN',          // 只列候选，不动工程
];

/** 电气发现的稳定键：优先用发现自带的 key（多器件发现需要区分总线），否则规则 + 位置。 */
export function findingKey(finding) {
  if (typeof finding?.key === 'string' && finding.key) return finding.key;
  return [finding?.rule ?? '', finding?.component ?? '', finding?.pin ?? ''].join('|');
}

/** 发现位置的展示文本：单器件用 `位号.引脚`，多器件发现用位号列表。 */
export function findingLocation(finding) {
  if (!finding) return '';
  if (finding.component) {
    return String(finding.pin ?? '') === '' ? String(finding.component) : `${finding.component}.${finding.pin}`;
  }
  if (Array.isArray(finding.components)) return finding.components.join('+');
  return '';
}

/** 引脚到网络的映射，键为 `位号.引脚号`。 */
export function pinNetMap(input) {
  const netlist = typeof input === 'string' ? normalizeNetlist(input) : input;
  const map = new Map();
  for (const component of netlist.components) {
    for (const pin of component.pins) {
      map.set(`${component.designator}.${pin.number}`, pin.net);
    }
  }
  return map;
}

/** 前后两份网表的引脚级差异（新增/删除/改网络），按 `位号.引脚号` 排序。 */
export function pinNetDelta(beforeInput, afterInput) {
  const before = pinNetMap(beforeInput);
  const after = pinNetMap(afterInput);
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const changes = [];
  for (const key of keys) {
    const fromNet = before.get(key) ?? null;
    const toNet = after.get(key) ?? null;
    if (fromNet === toNet) continue;
    const dot = key.indexOf('.');
    changes.push({ key, component: key.slice(0, dot), pin: key.slice(dot + 1), fromNet, toNet });
  }
  return changes;
}

/**
 * 从审查报告里挑候选修复。
 *
 * 提案与发现的对应关系有两种：直接改某个引脚（提案 component/pin 就是发现位置），
 * 以及改「导致该发现的那个元件」（例如 R1 把 I2C_SDA 上拉到 5 V，发现位置在
 * U1.18，提案位置在 R1.1）。两种都按确定性字段匹配，不做猜测。
 */
export function selectCandidates(report) {
  const audit = report?.audit;
  if (!audit || !Array.isArray(audit.findings) || !Array.isArray(audit.proposals)) return [];
  return audit.proposals.map((proposal, index) => {
    const finding = audit.findings.find(candidate => {
      if (proposal.kind === 'relocate-address-pin') {
        return candidate.rule === 'I2C_ADDRESS_CONFLICT'
          && Array.isArray(candidate.components) && candidate.components.includes(proposal.component)
          && candidate.sdaNet === proposal.busSda && candidate.sclNet === proposal.busScl
          && candidate.address7Bit === proposal.address7Bit;
      }
      if (candidate.component === proposal.component && String(candidate.pin) === String(proposal.pin)) return true;
      return candidate.resistor === proposal.component && String(candidate.resistorPin) === String(proposal.pin);
    });
    if (!finding) return null;
    return {
      index,
      finding,
      proposal,
      findingKey: findingKey(finding),
      action: {
        designator: proposal.component,
        pin: String(proposal.pin),
        fromNet: proposal.fromNet,
        toNet: proposal.toNet,
      },
    };
  }).filter(Boolean).sort((a, b) => a.index - b.index);
}

function pcbFindingKey(finding) {
  return [finding?.rule ?? '', finding?.component ?? '', finding?.pin ?? ''].join('|');
}

/**
 * 单步闸门。输入：改之前/之后的审查报告、候选、改之前/之后的原理图网表原文，
 * 以及此前已经修过的引脚（`allowedPins`，用于判断 PCB 差异是否都在预期内）。
 *
 * 返回 { passed, checks, reasons }；任一 check 不通过就 passed=false，调用方回滚。
 */
export function evaluateGate({ beforeReport, afterReport, candidate, beforeNetlist, afterNetlist, allowedPins = [] }) {
  const reasons = [];
  const checks = {};
  const beforeFindings = new Map((beforeReport?.audit?.findings || []).map(finding => [findingKey(finding), finding]));
  const afterFindings = (afterReport?.audit?.findings || []);

  const targetKey = findingKey(candidate.finding);
  const targetRemoved = beforeFindings.has(targetKey) && !afterFindings.some(finding => findingKey(finding) === targetKey);
  checks.targetFindingRemoved = {
    ok: targetRemoved,
    target: candidate.findingKey,
    afterFindings: afterFindings.map(finding => findingKey(finding)),
  };
  if (!targetRemoved) reasons.push(`目标发现没有消失：${targetKey}`);

  const newFindings = afterFindings.filter(finding => !beforeFindings.has(findingKey(finding)));
  checks.noNewFindings = { ok: newFindings.length === 0, newFindings: newFindings.map(finding => findingKey(finding)) };
  if (newFindings.length) reasons.push(`出现 ${newFindings.length} 条新电气发现`);

  // 待确认项不能变多：修复不能以「把不确定藏起来/制造新的不确定」换通过。
  const beforeUnverified = new Set((beforeReport?.audit?.unverified || []).map(uncertaintyKey));
  const newUnverified = (afterReport?.audit?.unverified || []).filter(finding => !beforeUnverified.has(uncertaintyKey(finding)));
  checks.noNewUnverified = { ok: newUnverified.length === 0, newUnverified: newUnverified.map(uncertaintyKey) };
  if (newUnverified.length) reasons.push(`新增 ${newUnverified.length} 条待确认项`);

  // 检查完整性：修改前有 DRC 数据、修改后却拿不到，视为检查失败，不能当 0 违规通过。
  const beforePages = Array.isArray(beforeReport?.eda?.pages) ? beforeReport.eda.pages : null;
  const afterPages = Array.isArray(afterReport?.eda?.pages) ? afterReport.eda.pages : null;
  const sameDocuments = beforePages && afterPages && beforePages.length === afterPages.length
    && beforePages.every(page => afterPages.some(next => (next.page || next.name || '') === (page.page || page.name || '')));
  const integrityProblems = [...inspectionProblems(beforeReport?.eda), ...inspectionProblems(afterReport?.eda)];
  const drcDataComplete = !!sameDocuments && integrityProblems.length === 0;
  const newDrcViolations = drcDelta(beforeReport?.eda, afterReport?.eda, 'schematic');
  checks.drcComplete = { ok: drcDataComplete, beforePages: beforePages?.length ?? null, afterPages: afterPages?.length ?? null, problems: integrityProblems };
  if (!drcDataComplete) reasons.push('修改后缺少 DRC 数据，检查不完整');
  checks.noNewDrcViolations = { ok: newDrcViolations.length === 0, newViolations: [...new Set(newDrcViolations)] };
  if (newDrcViolations.length) reasons.push(`出现 ${newDrcViolations.length} 条新 DRC 违规`);

  const expectedDelta = [{
    key: `${candidate.action.designator}.${candidate.action.pin}`,
    component: candidate.action.designator,
    pin: String(candidate.action.pin),
    fromNet: candidate.action.fromNet,
    toNet: candidate.action.toNet,
  }];
  const actualDelta = beforeNetlist && afterNetlist ? pinNetDelta(beforeNetlist, afterNetlist) : [];
  const normalizedDelta = actualDelta.map(change => ({
    key: change.key,
    component: change.component,
    pin: change.pin,
    fromNet: change.fromNet,
    toNet: change.toNet,
  }));
  const deltaOk = JSON.stringify(normalizedDelta) === JSON.stringify(expectedDelta);
  checks.netlistDelta = { ok: deltaOk, expected: expectedDelta, actual: normalizedDelta };
  if (!deltaOk) reasons.push('网表差异与提案不一致（多改、少改或改了别的引脚）');
  let invariantError = null;
  try {
    const component = normalizeNetlist(beforeNetlist).components.find(c => c.designator === candidate.action.designator);
    assertExpectedPinChange(beforeNetlist, afterNetlist, { componentId: component?.id,
      pin: String(candidate.action.pin), fromNet: candidate.action.fromNet, toNet: candidate.action.toNet,
      expectedFingerprint: netlistFingerprint(beforeNetlist) });
  } catch (error) { invariantError = String(error.message); }
  checks.componentInvariants = { ok: !invariantError, error: invariantError };
  if (invariantError) reasons.push('器件、属性或引脚身份发生未批准变化');
  const reducedCoverage = Object.entries(beforeReport?.audit?.coverage || {}).filter(([key, value]) =>
    key.startsWith('checked') && Number.isFinite(value) && (!Number.isFinite(afterReport?.audit?.coverage?.[key])
      || afterReport.audit.coverage[key] < value)).map(([key]) => key);
  checks.coverageNotReduced = { ok: reducedCoverage.length === 0, reduced: reducedCoverage };
  if (reducedCoverage.length) reasons.push('修复后检查覆盖减少');

  const drcBefore = beforeReport?.eda ?? {};
  const drcAfter = afterReport?.eda ?? {};
  const schematicDrcOk = drcDataComplete
    && (drcAfter.drcViolations ?? 0) <= (drcBefore.drcViolations ?? 0)
    && (drcAfter.drcItems ?? 0) <= (drcBefore.drcItems ?? 0);
  checks.schematicDrcNotWorse = {
    ok: schematicDrcOk,
    before: { violations: drcBefore.drcViolations ?? null, items: drcBefore.drcItems ?? null },
    after: { violations: drcAfter.drcViolations ?? null, items: drcAfter.drcItems ?? null },
  };
  if (!schematicDrcOk) reasons.push('原理图 DRC 变多');

  const pcbAdded = drcDelta(drcBefore, drcAfter, 'pcb');
  const pcbDrcOk = drcDataComplete && pcbAdded.length === 0 && (drcAfter.pcbDrcViolations ?? 0) <= (drcBefore.pcbDrcViolations ?? 0)
    && !((drcAfter.pcbDrcIncomplete && !drcBefore.pcbDrcIncomplete));
  checks.pcbDrcNotWorse = {
    ok: pcbDrcOk,
    added: pcbAdded,
    before: { violations: drcBefore.pcbDrcViolations ?? null, incomplete: !!drcBefore.pcbDrcIncomplete },
    after: { violations: drcAfter.pcbDrcViolations ?? null, incomplete: !!drcAfter.pcbDrcIncomplete },
  };
  if (!pcbDrcOk) reasons.push('PCB DRC 变多或结果不完整');

  const allowed = [...allowedPins, { component: candidate.action.designator, pin: String(candidate.action.pin) }];
  const beforePcbKeys = new Set((beforeReport?.pcb?.findings || []).map(pcbFindingKey));
  const newPcbFindings = (afterReport?.pcb?.findings || []).filter(finding => !beforePcbKeys.has(pcbFindingKey(finding)));
  const unexpectedPcb = newPcbFindings.filter(finding => !allowed.some(pin =>
    finding.component === pin.component && String(finding.pin) === String(pin.pin)));
  checks.pcbDiffOnlyExpectedPins = {
    ok: unexpectedPcb.length === 0,
    expectedPins: allowed,
    newPcbFindings: newPcbFindings.map(finding => pcbFindingKey(finding)),
    unexpectedPcb: unexpectedPcb.map(finding => pcbFindingKey(finding)),
  };
  if (unexpectedPcb.length) reasons.push(`PCB 出现 ${unexpectedPcb.length} 条预期之外的差异`);

  return { passed: reasons.length === 0, checks, reasons };
}

/** 写入 Markdown 报告的一步摘要行。 */
export function stepReportRow(step) {
  const candidate = step.candidate;
  const check = name => (step.gate.checks[name]?.ok ? '过' : '不过');
  return [
    step.index,
    `${candidate.finding.rule} @ ${findingLocation(candidate.finding)}`,
    `${candidate.action.designator}.${candidate.action.pin} ${candidate.action.fromNet} → ${candidate.action.toNet}`,
    check('netlistDelta'),
    check('schematicDrcNotWorse'),
    check('pcbDrcNotWorse'),
    step.accepted ? '保留' : '回滚',
  ];
}
