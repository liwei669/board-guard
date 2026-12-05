// 修复方案（repair plan）：只出方案、不改工程，等人确认后再执行。
//
// 设计原则：找到问题 → 总结问题 → 给出修改意见 → 人决定「自查（只看）」还是「自动修复」。
// 方案文件是纯数据 + 人读的 Markdown；执行由 agent-run --apply 完成，且会校验工程清单哈希，
// 工程一变方案即失效，避免拿旧方案去改新板子。

const RULE_ADVICE = {
  PULLUP_RAIL_TOO_HIGH: '把上拉电阻接回器件允许的电源轨（如 3V3），或改用允许该电压的器件 / 加电平转换。',
  ENABLE_PIN_FLOATING: '给使能脚加上拉或下拉到确定电平，或接到控制器 GPIO。',
  ENABLE_PIN_TIED_OFF: '去掉把使能脚下拉锁死的电阻，或改接有效电平。',
  TRANSCEIVER_ENABLE_INVALID: '把收发器使能脚改接有效电平，不要硬接无效电平。',
  LEVEL_SHIFTER_DIRECTION_REVERSED: '把电平转换器的方向脚接成与 A→B 信号方向一致的电平。',
  MOSFET_GATE_DEFAULT_ON: '栅极增加下拉（或改接），保证上电默认关断。',
  I2C_ADDRESS_CONFLICT: '把其中一个器件的地址脚改接另一电平（例如 0x48→0x49），消除总线地址冲突。',
  I2C_MISSING_PULLUP: '在 SDA/SCL 上补 2.2–10 kΩ 上拉到器件允许的电源轨。',
  CROSS_DOMAIN_OVER_VOLTAGE: '降低驱动侧电压，或加电平转换 / 分压后再进器件。',
  INPUT_VIH_VIOLATION: '提高驱动高电平（换电源域或加电平转换），或换用 VIH 更低的器件。',
  DUAL_RAIL_SUPPLY_UNPOWERED: '把该侧供电脚接到声明供电模式下的电源网络。',
  RC_DELAY_CAP_NOT_GROUNDED: '把延时电容的另一端接到 0 V（GND）。',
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
export function buildRepairPlan({ project, config, projectManifestDigest, configSha256, report, candidates, generatedAt = new Date().toISOString() }) {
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
    .filter(finding => !proposed.has(finding.findingKey || `${finding.rule}|${finding.component}|${finding.pin}`))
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

  return {
    version: 1,
    mode: 'plan',
    generatedAt,
    project,
    config,
    projectManifestDigest,
    configSha256,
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
  };
}

/** 执行前校验方案是否仍对应当前工程与配置；返回不通过原因数组（空数组=通过）。 */
export function verifyPlan(plan, { projectManifestDigest, configSha256 }) {
  const problems = [];
  if (!plan || plan.version !== 1 || !Array.isArray(plan.steps)) problems.push('方案文件格式不对');
  if (plan?.mode !== 'plan') problems.push('不是修复方案文件');
  if (plan?.projectManifestDigest !== projectManifestDigest) problems.push('工程已变化（清单 SHA-256 不一致），请重新生成方案');
  if (plan?.configSha256 !== configSha256) problems.push('审查配置已变化（SHA-256 不一致），请重新生成方案');
  return problems;
}

export function renderRepairPlanMarkdown(plan) {
  const lines = [];
  lines.push('# BoardGuard 修复方案（未执行）', '');
  lines.push(`- 工程：\`${plan.project}\``);
  lines.push(`- 配置：\`${plan.config}\``);
  lines.push(`- 生成时间：${plan.generatedAt}`);
  lines.push(`- 工程清单 SHA-256：\`${plan.projectManifestDigest}\``);
  lines.push(`- 结论：发现 ${plan.summary.findings} 条；可自动修 ${plan.summary.autoFixable} 条；需人工判断 ${plan.summary.needsHuman} 条；待确认 ${plan.summary.unverified} 条`);
  lines.push('', '**本文件只是建议，工程一个字节都没有改。** 确认后才执行 `--apply`。', '');

  if (plan.steps.length) {
    lines.push('## 建议的修改（按顺序执行）', '');
    for (const step of plan.steps) {
      lines.push(`### ${step.index}. ${step.rule} — ${step.location.component}.${step.location.pin}${step.location.pinName ? ` (${step.location.pinName})` : ''}`);
      lines.push('');
      lines.push(`- 问题：${step.problem || '（见 finding）'}`);
      lines.push(`- 修改建议：${step.suggestion}`);
      lines.push(`- 依据：${step.evidence?.publisher || '未知厂商'}《${step.evidence?.document || '未知文档'}》${step.evidence?.pinTable ? `，引脚表 ${step.evidence.pinTable.page} 页 ${step.evidence.pinTable.table}` : ''}${step.evidence?.url ? `，${step.evidence.url}` : ''}`);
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