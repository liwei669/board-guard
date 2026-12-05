// Validates a model reply against the deterministic audit it was asked to
// explain. The model may only talk about findings that exist, parts that exist
// and nets that exist; anything invented is rejected and never reaches a report.

export function parseJsonLoose(text) {
  if (typeof text !== 'string') throw new Error('model content is not a string');
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('model content contains no JSON object');
  }
}

const ACTIONS = new Set(['reconnect', 'change-value', 'replace-part', 'none']);
const CONFIDENCE = new Set(['high', 'medium', 'low']);

export function validateModelOutput(raw, { report, netlist }) {
  let data;
  try {
    data = typeof raw === 'string' ? parseJsonLoose(raw) : raw;
  } catch (error) {
    return { data: null, errors: [error.message] };
  }

  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { data: null, errors: ['model result must be an object'] };
  const findingIds = new Set((report.findings || []).map((_, index) => `F${index + 1}`));
  const components = new Map(netlist.components.map(component => [component.designator, component]));
  const nets = new Set();
  for (const component of netlist.components) {
    for (const pin of component.pins) if (pin.net) nets.add(pin.net);
  }

  if (typeof data.summary !== 'string' || !data.summary.trim()) errors.push('summary must be a nonempty string');
  if (!Array.isArray(data.items)) {
    errors.push('items must be an array');
  } else {
    const seen = new Set();
    for (const [index, item] of data.items.entries()) {
      const at = `items[${index}]`;
      if (!item || typeof item !== 'object') { errors.push(`${at} must be an object`); continue; }
      if (!findingIds.has(item.findingId)) errors.push(`${at}.findingId is not a finding in this audit: ${item.findingId}`);
      else if (seen.has(item.findingId)) errors.push(`${at}.findingId is duplicated: ${item.findingId}`);
      else seen.add(item.findingId);
      if (typeof item.explanation !== 'string' || !item.explanation.trim()) errors.push(`${at}.explanation is empty`);
      if (typeof item.rootCause !== 'string' || !item.rootCause.trim()) errors.push(`${at}.rootCause is empty`);
      const finding = /^F\d+$/.test(item.findingId || '') ? report.findings?.[Number(item.findingId.slice(1)) - 1] : null;
      if (finding) {
        // 仅校验带 V/伏单位的显式数字；自然语言仍不是程序证据，不能驱动写回。
        const values = ['voltage', 'pullupVoltage', 'supplyVoltage', 'highInputLimit', 'limit', 'biasVoltage', 'threshold', 'sourceVoltage', 'margin']
          .map(key => finding[key]).filter(Number.isFinite);
        if (Number.isFinite(finding.highInputLimit) && Number.isFinite(finding.supplyVoltage)) values.push(finding.highInputLimit - finding.supplyVoltage);
        for (const text of [item.explanation, item.rootCause, item.fix?.note]) {
          for (const match of String(text || '').matchAll(/([+-]?\d+(?:\.\d+)?)\s*(?:V\b|伏)/gi)) {
            if (!values.some(value => Math.abs(value - Number(match[1])) < 1e-9)) errors.push(`${at} quotes a voltage absent from this finding: ${match[0]}`);
          }
        }
      }
      if (!CONFIDENCE.has(item.confidence)) errors.push(`${at}.confidence must be high, medium or low`);

      if (!Array.isArray(item.evidenceRefs) || item.evidenceRefs.some(ref => !findingIds.has(ref))) {
        errors.push(`${at}.evidenceRefs must only reference finding ids in this audit`);
      }

      const fix = item.fix;
      if (!fix || typeof fix !== 'object') { errors.push(`${at}.fix must be an object`); continue; }
      if (!ACTIONS.has(fix.action)) errors.push(`${at}.fix.action is not supported: ${fix.action}`);
      if (fix.action !== 'none') {
        const component = components.get(fix.component);
        if (!component) {
          errors.push(`${at}.fix.component is not on this board: ${fix.component}`);
        } else if (fix.pin != null && !component.pins.some(pin => pin.number === String(fix.pin))) {
          errors.push(`${at}.fix.pin does not exist on ${fix.component}: ${fix.pin}`);
        }
        if (component && fix.fromNet != null) {
          const pin = component.pins.find(pin => pin.number === String(fix.pin));
          if (!pin || pin.net !== fix.fromNet) errors.push(`${at}.fix.fromNet does not match the actual pin net`);
        }
        for (const key of ['fromNet', 'toNet']) {
          if (fix[key] != null && !nets.has(fix[key])) errors.push(`${at}.fix.${key} is not a net on this board: ${fix[key]}`);
        }
        if (fix.action === 'reconnect' && !fix.toNet) errors.push(`${at}.fix.toNet is required for reconnect`);
        if (fix.action === 'change-value' && (fix.value == null || fix.value === '')) errors.push(`${at}.fix.value is required for change-value`);
      }
    }
    for (const id of findingIds) if (!seen.has(id)) errors.push(`finding ${id} has no explanation`);
  }

  if (!Array.isArray(data.limitations) || data.limitations.some(item => typeof item !== 'string')) {
    errors.push('limitations must be an array of strings');
  }

  return { data, errors };
}
