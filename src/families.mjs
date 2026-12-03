// Component family recognition for netlists exported from real projects.
// Real boards drawn from the generic library carry no Manufacturer Part or
// Supplier Part, so exact-part matching alone would leave every component
// unknown. This module only claims a family (resistor, capacitor, ...), never
// an electrical limit; limits still come from curated device profiles.

const CAPACITANCE = /^(\d+(?:\.\d+)?)\s*(p|n|u|µ)F\b/i;
const RESISTANCE = /^(\d+(?:\.\d+)?)\s*(k|m|r|Ω|ohm)?\s*$/i;

const CAP_SCALE = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6 };
const RES_SCALE = { k: 1e3, m: 1e-3, r: 1, 'Ω': 1, ohm: 1 };

export function parsePassiveValue(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;

  const cap = text.match(CAPACITANCE);
  if (cap) return { family: 'capacitor', farads: Number(cap[1]) * CAP_SCALE[cap[2].toLowerCase()] };

  const res = text.match(RESISTANCE);
  if (res) {
    const unit = (res[2] || '').toLowerCase();
    return { family: 'resistor', ohms: Number(res[1]) * (RES_SCALE[unit] ?? 1) };
  }
  return null;
}

export function parseResistorOhms(value) {
  const parsed = parsePassiveValue(value);
  return parsed?.family === 'resistor' ? parsed.ohms : null;
}

export function classifyComponent(component) {
  const props = component.props || {};
  const text = [props.DeviceName, props.Name, props.Value, props.FootprintName].filter(Boolean).join(' ');
  const designator = String(props.Designator || '');
  const pinNames = component.pins.map(pin => String(pin.name).trim());

  if (/\bLED\b/i.test(text)) return { family: 'led', basis: 'name' };
  if (/FERRITE|BEAD/i.test(text)) return { family: 'ferrite', basis: 'name' };
  if (/PTC|FUSE/i.test(text)) return { family: 'fuse', basis: 'name' };

  const parsed = parsePassiveValue(props.Value) || parsePassiveValue(props.Name);
  if (parsed) return { ...parsed, basis: 'value' };

  if (component.pins.length === 3 && pinNames.length === 3
    && pinNames.every(name => /^[EBCGDS]$/i.test(name))) {
    return { family: 'transistor', basis: 'pin-names' };
  }
  if (/^(JP|J|CN|P)\d+$/i.test(designator)) return { family: 'connector', basis: 'designator' };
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
