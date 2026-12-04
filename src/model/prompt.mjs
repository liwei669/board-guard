// Builds the model prompt for BoardGuard's explanation layer.
//
// The deterministic audit is the source of truth. The model receives only the
// facts that audit produced (findings, evidence, the pins and nets involved)
// and is asked to explain them and to propose a fix that can be checked by
// code afterwards. It is never asked to re-derive voltages or to invent parts.

const SYSTEM_PROMPT = [
  '你是 BoardGuard 的电路审查解释层。上游是一个确定性审查程序，它已经给出结论和证据。',
  '你的任务只有两件：用工程师能读懂的话解释每条结论；在给定器件与网络范围内提出最小修改。',
  '硬性约束：',
  '1. 只能使用输入 JSON 中出现的事实。不得发明器件、位号、网络名、引脚号或手册参数。',
  '2. 不得重新计算或改写上游给出的电压、限值和裕量；引用时照抄。',
  '3. 修改建议只能使用已有位号与已有网络。没有把握时 action 用 "none"，confidence 用 "low"。',
  '4. 每条结论必须恰好对应一个 findingId，不得合并、拆分或新增结论。',
  '5. action 为 "change-value" 时 value 必填；算不出确定数值就改用 action "none"，不得留空。',
  '6. 只输出一个 JSON 对象，不要 Markdown、不要代码块、不要额外说明。',
  '',
  '输出结构：',
  '{',
  '  "summary": "一句话总述，中文",',
  '  "items": [',
  '    {',
  '      "findingId": "F1",',
  '      "explanation": "这条结论意味着什么，中文，2-4 句",',
  '      "rootCause": "最可能的设计原因，中文，1-2 句",',
  '      "fix": {',
  '        "action": "reconnect | change-value | replace-part | none",',
  '        "component": "已有位号或 null",',
  '        "pin": "已有引脚号或 null",',
  '        "fromNet": "已有网络名或 null",',
  '        "toNet": "已有网络名或 null",',
  '        "value": "新数值或 null",',
  '        "note": "一句话说明，中文"',
  '      },',
  '      "confidence": "high | medium | low",',
  '      "evidenceRefs": ["F1"]',
  '    }',
  '  ],',
  '  "limitations": ["这次解释覆盖不到的地方，中文"]',
  '}',
].join('\n');

const netsOf = component => component.pins.filter(pin => pin.net).map(pin => pin.net);

function componentDigest(component) {
  return {
    designator: component.designator,
    value: component.props.Value ?? null,
    deviceName: component.props.DeviceName ?? null,
    manufacturerPart: component.manufacturerPart || null,
    pins: component.pins.map(pin => ({ number: pin.number, name: pin.name, net: pin.net || null })),
  };
}

export function buildModelRequest({ report, netlist, caseId, config }) {
  const findings = (report.findings || []).map((finding, index) => ({
    id: `F${index + 1}`,
    rule: finding.rule,
    component: finding.component,
    pin: finding.pin ?? null,
    pinName: finding.pinName ?? null,
    net: finding.net ?? finding.signalNet ?? null,
    resistor: finding.resistor ?? null,
    railNet: finding.railNet ?? null,
    voltage: finding.voltage ?? finding.pullupVoltage ?? null,
    limit: finding.limit ?? finding.highInputLimit ?? null,
    margin: finding.margin ?? null,
    message: finding.message,
    qualification: finding.qualification ?? null,
    evidence: finding.evidence ?? null,
  }));

  const involved = new Set();
  for (const finding of report.findings || []) {
    for (const key of ['component', 'resistor']) if (finding[key]) involved.add(finding[key]);
  }
  const focusNets = new Set(findings.flatMap(item => [item.net, item.railNet]).filter(Boolean));
  for (const component of netlist.components) {
    if (netsOf(component).some(net => focusNets.has(net))) involved.add(component.designator);
  }

  const components = netlist.components
    .filter(component => involved.has(component.designator))
    .slice(0, 30)
    .map(componentDigest);

  const payload = {
    caseId,
    audit: {
      status: report.status,
      findings,
      unverified: (report.unverified || []).map(item => ({ code: item.code, component: item.component ?? null, message: item.message })),
      limitation: report.limitation,
    },
    rails: config?.rails ?? {},
    components,
  };

  return {
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(payload, null, 2) },
    ],
    payload,
  };
}
