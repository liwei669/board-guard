// Component family recognition for netlists exported from real projects.
// Real boards drawn from the generic library carry no Manufacturer Part or
// Supplier Part, so exact-part matching alone would leave every component
// unknown. This module only claims a family (resistor, capacitor, ...), never
// an electrical limit; limits still come from curated device profiles.

const CAPACITANCE = /^(\d+(?:\.\d+)?)\s*(p|n|u|µ)F\b/i;
const INDUCTANCE = /^(\d+(?:\.\d+)?)\s*(p|n|u|µ)H\b/i;
// Accepts 10k, 10kΩ, 10 kOhm, 0R, 330, 10mΩ. The unit letter and the ohm sign
// are separate groups because real library values write both ("10kΩ").
const RESISTANCE = /^(\d+(?:\.\d+)?)\s*(k|m|r)?\s*(?:Ω|ohms?)?\s*$/i;

const CAP_SCALE = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6 };
const IND_SCALE = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6 };
const RES_SCALE = { k: 1e3, K: 1e3, m: 1e-3, M: 1e6, r: 1, R: 1, '': 1 };

export function parsePassiveValue(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;

  const cap = text.match(CAPACITANCE);
  if (cap) return { family: 'capacitor', farads: Number(cap[1]) * CAP_SCALE[cap[2].toLowerCase()] };

  const ind = text.match(INDUCTANCE);
  if (ind) return { family: 'inductor', henries: Number(ind[1]) * IND_SCALE[ind[2].toLowerCase()] };

  const res = text.match(RESISTANCE);
  if (res) {
    // 电阻的 M（兆）与 m（毫）不可忽略大小写，否则 10 MΩ 会变成 0.01 Ω。
    const unit = res[2] || '';
    return { family: 'resistor', ohms: Number(res[1]) * (RES_SCALE[unit] ?? 1) };
  }
  return null;
}

export function parseResistorOhms(value) {
  const parsed = parsePassiveValue(value);
  return parsed?.family === 'resistor' ? parsed.ohms : null;
}

// Footprint names are the most reliable family hint on boards drawn from a
// vendor library: R0603, C0603, LED0603, SOT-23, TEST-SMD, RELAY-TH, ...
const FOOTPRINT_FAMILIES = [
  [/^R\d|^RES/i, 'resistor'],
  [/^C\d|^CAP/i, 'capacitor'],
  [/^L\d|^IND/i, 'inductor'],
  [/^LED/i, 'led'],
  [/^D\d|^DIODE|^SOD|^SMA|^SMB|^SMC/i, 'diode'],
  [/^F\d|^FUSE/i, 'fuse'],
  [/^TEST/i, 'testpoint'],
  [/^SW/i, 'switch'],
  [/^RELAY/i, 'relay'],
  [/^CONN|^HDR|^KF|^TYPE-C|^FPC|^PZ|^XH/i, 'connector'],
];

const DESIGNATOR_FAMILIES = {
  R: 'resistor', C: 'capacitor', L: 'inductor', D: 'diode', Q: 'transistor',
  U: 'ic', J: 'connector', CN: 'connector', P: 'connector', SW: 'switch',
  K: 'relay', TP: 'testpoint', F: 'fuse', JP: 'connector', LED: 'led',
};

export function classifyComponent(component) {
  const props = component.props || {};
  const text = [props.DeviceName, props.Name, props.Value, props.FootprintName].filter(Boolean).join(' ');
  const footprint = String(props.FootprintName || '');
  const designator = String(props.Designator || '');
  const pinNames = component.pins.map(pin => String(pin.name).trim());

  if (/(^|[^A-Z])LED([^A-Z]|$)/i.test(text) || /^LED/i.test(footprint)) return { family: 'led', basis: 'name' };
  if (/FERRITE|BEAD/i.test(text)) return { family: 'ferrite', basis: 'name' };
  if (/PTC|FUSE/i.test(text)) return { family: 'fuse', basis: 'name' };

  const parsed = parsePassiveValue(props.Value) || parsePassiveValue(props.Name);
  if (parsed) return { ...parsed, basis: 'value' };

  for (const [pattern, family] of FOOTPRINT_FAMILIES) {
    if (pattern.test(footprint)) return { family, basis: 'footprint' };
  }

  if (component.pins.length === 3 && pinNames.length === 3
    && pinNames.every(name => /^[EBCGDS]$/i.test(name))) {
    return { family: 'transistor', basis: 'pin-names' };
  }

const DESIGNATOR_MIN_PINS = { ic: 3, relay: 3, switch: 2, transistor: 3 };

  const prefix = designator.match(/^([A-Za-z]+)/)?.[1]?.toUpperCase();
  if (prefix && DESIGNATOR_FAMILIES[prefix]) {
    const family = DESIGNATOR_FAMILIES[prefix];
    if (component.pins.length >= (DESIGNATOR_MIN_PINS[family] || 1)) return { family, basis: 'designator' };
  }

  if (component.pins.length >= 8) return { family: 'ic', basis: 'pin-count' };
  return { family: 'unknown', basis: 'none' };
}

// Coverage bookkeeping: which families were recognised, and which components
// still have no family at all. Family recognition is not an electrical review.
export function summarizeFamilies(components) {
  const byFamily = {};
  const unknown = [];
  for (const component of components) {
    const { family } = classifyComponent(component);
    byFamily[family] = (byFamily[family] || 0) + 1;
    if (family === 'unknown') unknown.push(component.designator);
  }
  return { byFamily, unknown };
}
