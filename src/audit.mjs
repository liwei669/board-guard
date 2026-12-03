import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const defaultProfiles = JSON.parse(readFileSync(new URL('../profiles/parts.json', import.meta.url), 'utf8')).parts;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

export function normalizeNetlist(input) {
  const raw = typeof input === 'string' ? JSON.parse(input.replace(/^\uFEFF/, '')) : input;
  if (!object(raw) || raw.version !== '2.0.0' || !object(raw.components) || !Object.keys(raw.components).length) {
    throw new Error('Expected a nonempty JLCEDA 2.0.0 netlist with a components object.');
  }
  const designators = new Set();
  const components = Object.entries(raw.components).map(([id, part]) => {
    if (!object(part) || !object(part.props) || !object(part.pinInfoMap) || !Object.keys(part.pinInfoMap).length) {
      throw new Error(`Missing component properties or pinInfoMap: ${id}`);
    }
    const designator = part.props.Designator;
    if (typeof designator !== 'string' || !designator || designators.has(designator)) {
      throw new Error(`Missing or duplicate designator: ${designator}`);
    }
    designators.add(designator);
    const pins = Object.entries(part.pinInfoMap).map(([number, pin]) => {
      if (!object(pin) || typeof pin.net !== 'string' || typeof pin.name !== 'string'
        || (pin.number !== undefined && String(pin.number) !== number)) {
        throw new Error(`Malformed pin: ${designator}.${number}`);
      }
      return { number, name: pin.name, net: pin.net };
    }).sort((a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }));
    return { id, designator, manufacturerPart: part.props['Manufacturer Part'] || '',
      supplierPart: part.props['Supplier Part'] || '', props: part.props, pins };
  }).sort((a, b) => a.id.localeCompare(b.id));
  return { projectId: raw.projectId, components };
}

export function netlistFingerprint(input) {
  return createHash('sha256').update(JSON.stringify(canonical(normalizeNetlist(input)))).digest('hex');
}

export function auditNetlist(input, config, profiles = defaultProfiles) {
  const netlist = normalizeNetlist(input);
  if (!object(config?.rails)) throw new Error('An explicit rail-voltage map is required.');
  for (const [net, voltage] of Object.entries(config.rails)) {
    if (!net || typeof voltage !== 'number' || !Number.isFinite(voltage) || voltage < 0) {
      throw new Error(`Invalid declared voltage: ${net}`);
    }
  }
  const rails = config.rails;
  const profileFor = component => profiles.find(p => p.manufacturerPart === component.manufacturerPart
    && (!p.supplierPart || p.supplierPart === component.supplierPart));
  const findings = [], unverified = [], proposals = [];
  const connections = new Map();
  for (const component of netlist.components) {
    if (!profileFor(component)) unverified.push({ code: 'UNKNOWN_PART', component: component.designator,
      message: 'No verified electrical profile for this part.' });
    for (const pin of component.pins) if (pin.net) {
      if (!connections.has(pin.net)) connections.set(pin.net, []);
      connections.get(pin.net).push({ component, pin });
    }
  }
  let checkedPullups = 0;
  for (const module of netlist.components) {
    const profile = profileFor(module);
    if (profile?.kind !== 'digital-module') continue;
    const supply = module.pins.find(pin => pin.number === profile.supplyPin);
    const vdd = supply && rails[supply.net];
    if (supply?.name !== profile.supplyPinName || !Number.isFinite(vdd)
      || vdd < profile.supplyMin || vdd > profile.supplyMax) {
      unverified.push({ code: 'UNVERIFIED_SUPPLY', component: module.designator,
        message: 'Supply pin identity or declared operating voltage cannot be verified.' });
      continue;
    }
    for (const io of module.pins.filter(pin => profile.inputPins[pin.number] && pin.net)) {
      if (io.name !== profile.inputPins[io.number]) {
        unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: module.designator, pin: io.number });
        continue;
      }
      const peers = connections.get(io.net) || [];
      for (const { component: resistor, pin: signalPin } of peers) {
        if (profileFor(resistor)?.kind !== 'resistor' || resistor.pins.length !== 2) continue;
        const railPin = resistor.pins.find(pin => pin.number !== signalPin.number);
        if (railPin.net === io.net) continue;
        const pullupVoltage = rails[railPin.net];
        if (!railPin.net || !Number.isFinite(pullupVoltage)) {
          unverified.push({ code: 'UNVERIFIED_RESISTOR_BRANCH', component: resistor.designator,
            net: railPin.net, message: 'The other resistor terminal has no declared voltage; no pull-up assumption made.' });
          continue;
        }
        if (pullupVoltage === 0) continue; // This rule does not assess pull-downs.
        checkedPullups++;
        const limit = Number((vdd + profile.inputHighMaxAboveSupply).toFixed(9));
        if (pullupVoltage <= limit + 1e-9) continue;
        const finding = {
          rule: 'PULLUP_RAIL_TOO_HIGH', severity: 'error',
          component: module.designator, pin: io.number, pinName: io.name, signalNet: io.net,
          resistor: resistor.designator, resistorPin: railPin.number, railNet: railPin.net,
          pullupVoltage, supplyVoltage: vdd, highInputLimit: limit,
          message: `${resistor.designator} pulls ${io.net} toward ${pullupVoltage} V; ${module.designator}.${io.name} specifies at most ${limit} V at a ${vdd} V supply.`,
          qualification: 'A voltage-compatibility risk under the declared undriven-input assumptions; pin voltage and damage are not simulated.',
          evidence: profile.evidence,
        };
        findings.push(finding);
        // A first-proof repair is offered only for one modeled GPIO and one resistor.
        if (peers.length === 2 && rails[supply.net] >= profile.inputHighMinSupplyRatio * vdd) {
          proposals.push({ kind: 'reconnect-pullup', componentId: resistor.id,
            component: resistor.designator, pin: railPin.number, fromNet: railPin.net,
            toNet: supply.net, expectedFingerprint: netlistFingerprint(input),
            reason: finding.message, evidence: profile.evidence });
        } else {
          unverified.push({ code: 'REPAIR_REQUIRES_REVIEW', net: io.net,
            message: 'Other bus participants prevent an automatic repair proposal.' });
        }
      }
    }
  }
  if (!checkedPullups) unverified.push({ code: 'NO_SUPPORTED_PULLUPS',
    message: 'No supported pull-up path was evaluated; this is not a passing electrical review.' });
  return {
    schemaVersion: 1, generatedAt: new Date().toISOString(),
    mode: 'deterministic-electrical-proof', projectId: netlist.projectId,
    status: findings.length ? 'ISSUES_FOUND' : unverified.length ? 'REVIEW_REQUIRED' : 'SUPPORTED_RULE_PASSED',
    fingerprint: netlistFingerprint(input), findings, unverified, proposals,
    coverage: { components: netlist.components.length, checkedPullups,
      rules: ['PULLUP_OVERVOLTAGE'], declaredRails: rails },
    assumptions: config,
    limitation: 'Only the supported pull-up overvoltage rule is checked. A passing result does not establish whole-board correctness or safety. Profiles are manually curated; no model was used in this proof.',
  };
}

export function assertExpectedPinChange(before, after, proposal) {
  if (netlistFingerprint(before) !== proposal.expectedFingerprint) throw new Error('Stale repair proposal.');
  const expected = structuredClone(normalizeNetlist(before));
  const component = expected.components.find(c => c.id === proposal.componentId);
  const pin = component?.pins.find(p => p.number === proposal.pin);
  if (!pin || pin.net !== proposal.fromNet) throw new Error('Repair precondition does not hold.');
  pin.net = proposal.toNet;
  if (JSON.stringify(canonical(expected)) !== JSON.stringify(canonical(normalizeNetlist(after)))) {
    throw new Error('Netlist differs beyond the proposed resistor-terminal change.');
  }
  return { changedPins: 1, unrelatedComponentPropertiesAndConnectionsUnchanged: true };
}
