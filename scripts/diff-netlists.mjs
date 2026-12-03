import { readFileSync } from 'node:fs';

const [aPath, bPath] = process.argv.slice(2);
if (!aPath || !bPath) { console.error('usage: node diff-boards.mjs <a.netlist.json> <b.netlist.json>'); process.exit(1); }
const load = path => {
  const raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  const out = new Map();
  for (const part of Object.values(raw.components)) {
    const designator = part.props.Designator;
    const pins = {};
    for (const [number, pin] of Object.entries(part.pinInfoMap)) pins[number] = { name: pin.name, net: pin.net };
    out.set(designator, {
      mpn: part.props['Manufacturer Part'] || '', deviceName: part.props.DeviceName || '',
      value: part.props.Value || '', footprint: part.props.FootprintName || '', pins,
    });
  }
  return out;
};
const a = load(aPath); const b = load(bPath);
const onlyA = [...a.keys()].filter(key => !b.has(key));
const onlyB = [...b.keys()].filter(key => !a.has(key));
const changes = [];
for (const [designator, left] of a) {
  const right = b.get(designator); if (!right) continue;
  for (const field of ['mpn', 'deviceName', 'value', 'footprint']) {
    if (left[field] !== right[field]) changes.push({ designator, kind: field, from: left[field], to: right[field] });
  }
  const numbers = new Set([...Object.keys(left.pins), ...Object.keys(right.pins)]);
  for (const number of numbers) {
    const lp = left.pins[number]; const rp = right.pins[number];
    if (!lp || !rp) { changes.push({ designator, kind: 'pin', pin: number, from: lp || null, to: rp || null }); continue; }
    if (lp.name !== rp.name) changes.push({ designator, kind: 'pin-name', pin: number, from: lp.name, to: rp.name });
    if (lp.net !== rp.net) changes.push({ designator, kind: 'net', pin: number, pinName: lp.name, from: lp.net, to: rp.net });
  }
}
console.log(JSON.stringify({ aComponents: a.size, bComponents: b.size, onlyA, onlyB, changeCount: changes.length, changes }, null, 2));

