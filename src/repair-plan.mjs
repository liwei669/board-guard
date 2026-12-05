// 修复方案（repair plan）：只出方案、不改工程，等人确认后再执行。
//
// 设计原则：找到问题 → 总结问题 → 给出修改意见 → 人决定「自查（只看）」还是「自动修复」。
// 方案文件是纯数据 + 人读的 Markdown；执行由 agent-run --apply 完成，且会校验工程清单哈希，
// 工程一变方案即失效，避免拿旧方案去改新板子。

import { findingKey } from './agent-loop.mjs';
import { sha256 } from './project-snapshot.mjs';

export function sealRepairPlan(plan) {
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const { planHash, ...content } = plan;
  plan.planHash = sha256(JSON.stringify(canonical(content)));
  return plan;
}

const RULE_ADVICE = {
  PULLUP_RAIL_TOO_HIGH: '把上拉电阻接回器件允许的电源轨（如 3V3），或改用允许该电压的器件 / 加电平转换。',
  ENABLE_FLOATING: '给使能脚加上拉或下拉到确定电平，或接到控制器 GPIO。',
  ENABLE_HELD_LOW: '确认该器件是否允许长期禁用；不允许时去掉把使能脚锁死在无效电平的电阻，改接有效电平。',
  TRANSCEIVER_ENABLE_STRAPPED: '确认收发器是否必须工作；需要工作时把使能脚改接有效电平，不要硬接禁用电平。',
  TRANSLATOR_DIRECTION_STRAPPED: '把电平转换器的方向脚接成与 A→B 信号方向一致的电平，或改由控制器驱动。',
  GATE_DEFAULT_ON: '栅极增加下拉（或改接），保证上电默认关断；同时核对源极电位与驱动状态。',
  I2C_ADDRESS_CONFLICT: '把其中一个器件的地址脚改接另一电平（例如 0x48→0x49），消除总线地址冲突。',
  I2C_PULLUP_MISSING: '在 SDA/SCL 上补 2.2–10 kΩ 上拉到器件允许的电源轨；若用外接/内部上拉，请在配置里声明。',
  DRIVER_ABS_MAX: '降低驱动侧电压，或加电平转换 / 分压后再进器件；不要用 VDD 直接当带载 VOH。',
  DRIVER_VIH_MIN: '提高驱动高电平（换电源域或加电平转换），或换用 VIH 更低的器件。',
  POWER_RAIL_UNREACHABLE: '把该侧供电脚接到声明供电模式下的电源网络；若该模式不需要工作，请在配置里排除。',
  ENABLE_DELAY_CAP_MISWIRED: '把延时电容的另一端接到 0 V（GND）；先确认该 RC 确实是上电延时用途。',
  PCB_COMPONENT_MISSING: '原理图与 PCB 器件不一致：在 EDA 里重新同步封装/更新 PCB，再复查差异。',
  PCB_NET_MISMATCH: '同一引脚在原理图与 PCB 的网络名不一致：核对是否改过网络名但未同步 PCB。',
  PCB_PIN_MISSING: 'PCB 缺少该引脚的连接：检查封装焊盘映射并重新同步。',
  PCB_PIN_EXTRA: 'PCB 多出该引脚的连接：检查误连或封装映射并重新同步。',
};

function adviceFor(rule) {
  return RULE_ADVICE[rule] || '该规则没有通用建议：请按 finding 的手册依据人工确认后修改。';
}

/**
 * 生成修复方案。
 * @param {object} input
 * @param {string} input.project 工程绝对路径
 * @param {string} input.config 审查配置绝对路径
 * @param {string} input.projectManifestDigest 原工程清单摘要（SHA-256）
 * @param {string} input.configSha256 配置文件的 SHA-256
 * @param {object} input.report 审查报告（含 audit.findings / audit.unverified）
 * @param {Array} input.candidates 确定性修复候选（selectCandidates 的输出）
 */
export function buildRepairPlan({ project, config, projectManifestDigest, configSha256, profileSha256 = null, runtimeFingerprint = null, report, candidates, generatedAt = new Date().toISOString() }) {
  const findings = report?.audit?.findings || [];
  const unverified = report?.audit?.unverified || [];
  const proposed = new Set((candidates || []).map(candidate => candidate.findingKey));
  const steps = (candidates || []).map((candidate, index) => {
    const finding = candidate.finding || {};
    const action = candidate.action || {};
    return {
      index: index + 1,
      findingKey: candidate.findingKey,
      rule: finding.rule || null,
      severity: finding.severity || null,
      location: {
        component: finding.component || null,
        pin: String(finding.pin ?? ''),
        pinName: finding.pinName || null,
        signalNet: finding.signalNet || null,
      },
      problem: finding.message || null,
      qualification: finding.qualification || null,
      evidence: finding.evidence || null,
      suggestion: `把 ${action.designator}.${action.pin} 从 \`${action.fromNet}\` 改接到 \`${action.toNet}\``,
      action: {
        designator: action.designator,
        pin: String(action.pin ?? ''),
        fromNet: action.fromNet,
        toNet: action.toNet,
      },
      expectedAfterCheck: [
        '该发现消失',
        '没有新增电气发现',
        '网表差异恰好只有这个引脚',
        '原理图 DRC 不更差',
        'PCB DRC 不更差',
        'PCB 差异只出现在这个引脚',
      ],
    };
  });
  const needsHuman = findings
    .filter(finding => !proposed.has(findingKey(finding)))
    .map(finding => ({
      rule: finding.rule || null,
      severity: finding.severity || null,
      location: {
        component: finding.component || null,
        pin: String(finding.pin ?? ''),
        pinName: finding.pinName || null,
        signalNet: finding.signalNet || null,
      },
      problem: finding.message || null,
      suggestion: adviceFor(finding.rule),
    }));

  return sealRepairPlan({
    version: 2,
    mode: 'plan',
    generatedAt,
    project,
    config,
    projectManifestDigest,
    configSha256,
    profileSha256,
    runtimeFingerprint,
    approved: false,
    summary: {
      findings: findings.length,
      unverified: unverified.length,
      autoFixable: steps.length,
      needsHuman: needsHuman.length,
    },
    steps,
    needsHuman,
    applyHint: '确认无误后执行：node scripts/agent-run.mjs <工程> <配置> --out <同一目录> --apply <本目录>/repair-plan.json',
  });
}

/** 执行前校验方案是否仍对应当前工程与配置；返回不通过原因数组（空数组=通过）。 */
export function verifyPlan(plan, { projectManifestDigest, configSha256, profileSha256, runtimeFingerprint }) {
  const problems = [];
  if (!plan || plan.version !== 2 || !Array.isArray(plan.steps)) problems.push('方案文件格式不对或为旧版本，请重新生成');
  if (plan?.mode !== 'plan') problems.push('不是修复方案文件');
  if (plan?.projectManifestDigest !== projectManifestDigest) problems.push('工程已变化（清单 SHA-256 不一致），请重新生成方案');
  if (plan?.configSha256 !== configSha256) problems.push('审查配置已变化（SHA-256 不一致），请重新生成方案');
  if (profileSha256 !== undefined && plan?.profileSha256 !== profileSha256) problems.push('器件 profile 已变化，请重新生成方案');
  if (runtimeFingerprint !== undefined && plan?.runtimeFingerprint !== runtimeFingerprint) problems.push('运行内核已变化，请重新生成方案');
  if (plan && typeof plan === 'object' && !Array.isArray(plan) && plan.planHash !== sealRepairPlan(structuredClone(plan)).planHash) problems.push('方案内容摘要不符');
  const seen = new Set();
  for (const step of Array.isArray(plan?.steps) ? plan.steps : []) {
    if (!step || typeof step.findingKey !== 'string' || !step.findingKey || seen.has(step.findingKey)
      || !step.action || ['designator', 'pin', 'fromNet', 'toNet'].some(key => typeof step.action[key] !== 'string' || !step.action[key])) {
      problems.push('方案步骤缺少有效动作或存在重复授权'); break;
    }
    seen.add(step.findingKey);
  }
  return problems;
}

export function renderRepairPlanMarkdown(plan) {
  const lines = [];
  lines.push('# BoardGuard 修复方案（未执行）', '');
  lines.push(`- 工程：\`${plan.project}\``);
  lines.push(`- 配置：\`${plan.config}\``);
  lines.push(`- 生成时间：${plan.generatedAt}`);
  lines.push(`- 工程清单 SHA-256：\`${plan.projectManifestDigest}\``);
  lines.push(`- 方案 SHA-256：\`${plan.planHash}\``);
  lines.push(`- 器件 profile SHA-256：\`${plan.profileSha256 || '未记录'}\``);
  lines.push(`- 结论：发现 ${plan.summary.findings} 条；可自动修 ${plan.summary.autoFixable} 条；需人工判断 ${plan.summary.needsHuman} 条；待确认 ${plan.summary.unverified} 条`);
  lines.push('', '**本文件只是建议，工程一个字节都没有改。** 确认后才执行 `--apply`。', '');

  if (plan.steps.length) {
    lines.push('## 建议的修改（按顺序执行）', '');
    for (const step of plan.steps) {
      lines.push(`### ${step.index}. ${step.rule} — ${step.location.component}.${step.location.pin}${step.location.pinName ? ` (${step.location.pinName})` : ''}`);
      lines.push('');
      lines.push(`- 问题：${step.problem || '（见 finding）'}`);
      lines.push(`- 修改建议：${step.suggestion}`);
      const evidence = step.evidence || {};
      lines.push(`- 依据：${evidence.publisher || '未知厂商'}《${evidence.document || '未知文档'}》${evidence.version ? `（${evidence.version}）` : ''}${evidence.url ? `，${evidence.url}` : ''}`);
      const tableLabels = { pinTable: '引脚表', voltageTable: '电压表', addressTable: '地址表', timingTable: '时序表', currentTable: '电流表' };
      for (const [key, label] of Object.entries(tableLabels)) {
        const table = evidence[key];
        if (!table || typeof table !== 'object') continue;
        const where = [table.page ? `第 ${table.page} 页` : '', table.table || '', table.row ? `行 ${table.row}` : '', table.conditions || ''].filter(Boolean).join(' ');
        lines.push(`  - ${label}：${where || '（未标注页码）'}`);
      }
      if (evidence.interpretation) lines.push(`  - 说明：${evidence.interpretation}`);
      if (step.qualification) lines.push(`- 适用范围：${step.qualification}`);
      lines.push(`- 复检要求：${step.expectedAfterCheck.join('；')}`);
      lines.push('');
    }
  } else {
    lines.push('## 建议的修改', '', '没有可自动执行的确定性修改。', '');
  }

  if (plan.needsHuman.length) {
    lines.push('## 需人工判断（没有确定性提案，程序不会动）', '');
    for (const item of plan.needsHuman) {
      lines.push(`- **${item.rule}** ${item.location.component}.${item.location.pin}${item.location.pinName ? ` (${item.location.pinName})` : ''}：${item.problem || ''}`);
      lines.push(`  - 修改意见：${item.suggestion}`);
    }
    lines.push('');
  }

  lines.push('## 下一步', '');
  lines.push('1. 自查/评审：直接看本文件，工程未被修改。');
  lines.push('2. 同意后执行：');
  lines.push('');
  lines.push('```powershell');
  lines.push(plan.applyHint);
  lines.push('```');
  lines.push('');
  lines.push('执行时会再次核对工程与配置的 SHA-256；对不上会拒绝执行，需要重新出方案。');
  return `${lines.join('\n')}\n`;
}
