import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { classifyComponent, parseResistorOhms, summarizeFamilies } from './families.mjs';

const defaultProfiles = JSON.parse(readFileSync(new URL('../profiles/parts.json', import.meta.url), 'utf8')).parts;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

// Each rule is opt-in through config.rules. The default keeps the v0.1 behavior
// (pull-up overvoltage only) so archived evidence and older configs stay valid.
export const SUPPORTED_RULES = ['PULLUP_OVERVOLTAGE', 'ENABLE_FLOATING', 'I2C_ADDRESS_CONFLICT', 'DRIVER_ABS_MAX'];
const DEFAULT_RULES = ['PULLUP_OVERVOLTAGE'];

// A complex board rarely has a curated profile for every part. config.reviewScope
// declares which designators this run is allowed to judge; everything else is
// reported as skipped instead of being turned into UNKNOWN_PART noise. Absent
// scope keeps the original whole-netlist behavior.
function normalizeReviewScope(input, components) {
  if (input === undefined) return null;
  if (!object(input)) throw new Error('config.reviewScope must be an object when provided.');
  if (!Array.isArray(input.components) || !input.components.length) {
    throw new Error('config.reviewScope.components must be a nonempty array of designators.');
  }
  const declared = new Set();
  for (const designator of input.components) {
    if (typeof designator !== 'string' || !designator) {
      throw new Error('config.reviewScope.components must contain nonempty designator strings.');
    }
    if (declared.has(designator)) throw new Error(`Duplicate designator in reviewScope: ${designator}`);
    declared.add(designator);
  }
  const known = new Set(components.map(component => component.designator));
  const missing = [...declared].filter(designator => !known.has(designator));
  if (missing.length) {
    throw new Error(`reviewScope references designators not present in the netlist: ${missing.join(', ')}`);
  }
  return declared;
}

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
  const requestedRules = config.rules === undefined ? DEFAULT_RULES : config.rules;
  if (!Array.isArray(requestedRules) || !requestedRules.length) {
    throw new Error('config.rules must be a nonempty array when provided.');
  }
  for (const rule of requestedRules) {
    if (!SUPPORTED_RULES.includes(rule)) throw new Error(`Unsupported rule: ${rule}`);
  }
  const rules = [...new Set(requestedRules)];
  const enabled = new Set(rules);

  const rails = config.rails;
  const reviewedDesignators = normalizeReviewScope(config.reviewScope, netlist.components);
  const reviewed = reviewedDesignators
    ? netlist.components.filter(component => reviewedDesignators.has(component.designator))
    : netlist.components;
  const skippedComponents = netlist.components.length - reviewed.length;
  const profileFor = component => profiles.find(profile => {
    if (profile.deviceName) {
      return profile.deviceName === component.props.DeviceName
        && (!profile.supplierPart || profile.supplierPart === component.supplierPart);
    }
    const aliases = profile.manufacturerPartAliases || [];
    const mpnMatches = Boolean(profile.manufacturerPart)
      && (profile.manufacturerPart === component.manufacturerPart || aliases.includes(component.manufacturerPart));
    return mpnMatches && (!profile.supplierPart || profile.supplierPart === component.supplierPart);
  });
  const findings = [], unverified = [], proposals = [];
  const familyOnly = [];
  const connections = new Map();
  for (const component of reviewed) {
    if (!profileFor(component)) {
      const { family, basis } = classifyComponent(component);
      if (family === 'unknown') {
        unverified.push({ code: 'UNKNOWN_PART', component: component.designator,
          message: 'Neither a curated electrical profile nor a component family could be established.' });
      } else {
        familyOnly.push({ component: component.designator, family, basis });
      }
    }
    for (const pin of component.pins) if (pin.net) {
      if (!connections.has(pin.net)) connections.set(pin.net, []);
      connections.get(pin.net).push({ component, pin });
    }
  }
  if (!reviewed.some(component => profileFor(component))) {
    unverified.push({ code: 'NO_MODELLED_COMPONENTS',
      message: 'No reviewed component has a curated electrical profile; family names alone cannot support an electrical verdict.' });
  }

  let checkedPullups = 0;
  if (enabled.has('PULLUP_OVERVOLTAGE')) {
    for (const module of reviewed) {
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
      const inputPins = profile.inputPins || {};
      if (!Object.keys(inputPins).length || !Number.isFinite(profile.inputHighMaxAboveSupply)) continue;
      for (const io of module.pins.filter(pin => inputPins[pin.number] && pin.net)) {
        if (io.name !== inputPins[io.number]) {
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
  }

  let checkedEnablePins = 0;
  if (enabled.has('ENABLE_FLOATING')) {
    for (const component of reviewed) {
      const profile = profileFor(component);
      if (!profile?.notFloatingPins) continue;
      for (const [number, name] of Object.entries(profile.notFloatingPins)) {
        const pin = component.pins.find(candidate => candidate.number === number);
        if (!pin || pin.name !== name) {
          unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: component.designator, pin: number,
            message: `Profile expects pin ${number} to be ${name}.` });
          continue;
        }
        checkedEnablePins++;
        if (pin.net) continue;
        findings.push({
          rule: 'ENABLE_FLOATING', severity: 'error',
          component: component.designator, pin: number, pinName: name,
          message: `${component.designator}.${name} has an empty net; the ${profile.manufacturerPart} datasheet states this pin must not be left floating.`,
          qualification: 'Flags only an explicitly empty pin net in the exported netlist; when a net exists this rule does not judge whether its driver is adequate.',
          evidence: profile.enableEvidence || profile.evidence,
        });
      }
    }
    if (!checkedEnablePins) {
      unverified.push({ code: 'NO_SUPPORTED_ENABLE_PINS',
        message: 'No profiled pin with a not-floating requirement was evaluated; this is not a passing review.' });
    }
  }

  let checkedI2cTargets = 0;
  if (enabled.has('I2C_ADDRESS_CONFLICT')) {
    const targets = [];
    for (const component of reviewed) {
      const profile = profileFor(component);
      if (profile?.kind !== 'i2c-target') continue;
      const pinOf = (number, name) => {
        const pin = component.pins.find(candidate => candidate.number === number);
        if (!pin || pin.name !== name) {
          unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: component.designator, pin: number,
            message: `Profile expects pin ${number} to be ${name}.` });
          return null;
        }
        return pin;
      };
      const sda = pinOf(profile.sdaPin, profile.sdaPinName);
      const scl = pinOf(profile.sclPin, profile.sclPinName);
      const supply = pinOf(profile.supplyPin, profile.supplyPinName);
      const address = pinOf(profile.addressPin, profile.addressPinName);
      if (!sda || !scl || !supply || !address) continue;
      const vdd = rails[supply.net];
      if (!Number.isFinite(vdd) || vdd < profile.supplyMin || vdd > profile.supplyMax) {
        unverified.push({ code: 'UNVERIFIED_SUPPLY', component: component.designator,
          message: 'Declared supply for this I2C target is missing or outside the datasheet range.' });
        continue;
      }
      if (!sda.net || !scl.net || !address.net) {
        unverified.push({ code: 'I2C_ADDRESS_UNRESOLVED', component: component.designator, net: address.net,
          message: 'SDA, SCL or the address pin is unconnected; the target address cannot be resolved.' });
        continue;
      }
      const role = rails[address.net] === 0 ? 'gnd'
        : address.net === supply.net ? 'vplus'
          : address.net === sda.net ? 'sda'
            : address.net === scl.net ? 'scl' : null;
      const resolved = role && profile.addressOptions?.[role];
      if (!resolved) {
        unverified.push({ code: 'I2C_ADDRESS_UNRESOLVED', component: component.designator, net: address.net,
          message: 'The address pin net is not a declared 0 V rail, the supply net, or this device\'s own SDA/SCL net.' });
        continue;
      }
      checkedI2cTargets++;
      targets.push({ component, sda: sda.net, scl: scl.net, address: resolved, evidence: profile.evidence });
    }
    const groups = new Map();
    for (const target of targets) {
      const key = `${target.sda}\u0000${target.scl}\u0000${target.address}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(target);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const components = group.map(target => target.component.designator).sort();
      findings.push({
        rule: 'I2C_ADDRESS_CONFLICT', severity: 'error',
        components, address7Bit: group[0].address, sdaNet: group[0].sda, sclNet: group[0].scl,
        message: `${components.join(', ')} share ${group[0].sda}/${group[0].scl} and all respond to ${group[0].address}.`,
        qualification: 'Conflict holds only for populated targets on one declared bus segment with no multiplexer or isolation modeled; bus signalling is not simulated.',
        evidence: group[0].evidence,
      });
    }
    if (!checkedI2cTargets) {
      unverified.push({ code: 'NO_SUPPORTED_I2C_TARGETS',
        message: 'No profiled I2C target was resolved on a declared bus segment; this is not a passing review.' });
    }
  }

  let checkedInterfacePins = 0;
  const interfaceChecks = [];
  if (enabled.has('DRIVER_ABS_MAX')) {
    const driverOnNet = net => {
      for (const { component, pin } of connections.get(net) || []) {
        const candidate = profileFor(component);
        if (!candidate?.outputPins?.[pin.number]) continue;
        const supply = component.pins.find(item => item.number === candidate.supplyPin);
        const voltage = supply && rails[supply.net];
        if (Number.isFinite(voltage)) return { component, pin, voltage, rail: supply.net };
      }
      return null;
    };

    for (const module of reviewed) {
      const profile = profileFor(module);
      if (profile?.kind !== 'module-interface' || !Number.isFinite(profile.inputAbsMaxAboveSupply)) continue;
      const vcc = rails[profile.supplyNet];
      if (!Number.isFinite(vcc) || vcc < profile.supplyMin || vcc > profile.supplyMax) {
        unverified.push({ code: 'UNVERIFIED_SUPPLY', component: module.designator,
          message: 'Declared module supply for this interface is missing or outside the datasheet range.' });
        continue;
      }
      const limit = Number((vcc + profile.inputAbsMaxAboveSupply).toFixed(9));
      for (const [number, name] of Object.entries(profile.inputPins || {})) {
        const pin = module.pins.find(candidate => candidate.number === number);
        if (!pin || pin.name !== name) {
          unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: module.designator, pin: number,
            message: `Profile expects pin ${number} to be ${name}.` });
          continue;
        }
        if (!pin.net) continue;
        checkedInterfacePins++;
        const peers = (connections.get(pin.net) || []).filter(peer => peer.pin !== pin);
        const record = { component: module.designator, pin: number, pinName: name, net: pin.net, limit, vcc };
        const direct = driverOnNet(pin.net);
        const resistors = peers.filter(peer => parseResistorOhms(peer.component.props.Value) !== null);
        let voltage = null;
        if (direct && peers.length === 1) {
          voltage = direct.voltage;
          Object.assign(record, { method: 'direct', voltage,
            driver: { component: direct.component.designator, pin: direct.pin.number, rail: direct.rail } });
        } else if (resistors.length === 2 && peers.length === 2) {
          const branches = resistors.map(peer => {
            const other = peer.component.pins.find(candidate => candidate.number !== peer.pin.number);
            return { peer, ohms: parseResistorOhms(peer.component.props.Value), net: other?.net || '' };
          });
          const shunt = branches.find(branch => rails[branch.net] === 0);
          const series = branches.find(branch => branch !== shunt && driverOnNet(branch.net));
          if (shunt && series) {
            const source = driverOnNet(series.net);
            voltage = Number((source.voltage * shunt.ohms / (series.ohms + shunt.ohms)).toFixed(9));
            Object.assign(record, { method: 'resistive-divider', voltage,
              driver: { component: source.component.designator, pin: source.pin.number, rail: source.rail },
              divider: { series: series.peer.component.designator, seriesOhms: series.ohms,
                shunt: shunt.peer.component.designator, shuntOhms: shunt.ohms } });
          }
        }
        if (voltage === null) {
          record.method = 'not-evaluated';
          interfaceChecks.push(record);
          continue;
        }
        record.margin = Number((limit - voltage).toFixed(9));
        record.verdict = voltage > limit ? 'EXCEEDS' : 'WITHIN';
        interfaceChecks.push(record);
        if (voltage > limit) {
          findings.push({
            rule: 'DRIVER_ABS_MAX', severity: 'error',
            component: module.designator, pin: number, pinName: name, net: pin.net,
            voltage, limit, margin: record.margin, method: record.method,
            driver: record.driver, divider: record.divider,
            message: `${pin.net} reaches ${voltage} V at ${module.designator}.${name}; ${profile.manufacturerPart || profile.deviceName} limits any input to VCC+${profile.inputAbsMaxAboveSupply} V, i.e. ${limit} V at a ${vcc} V supply.`,
            qualification: 'The high level is computed from the declared driver rail and, when present, a two-resistor divider; transients, loading and the module input structure are not simulated.',
            evidence: profile.evidence,
          });
        }
      }
    }
    if (!checkedInterfacePins) {
      unverified.push({ code: 'NO_SUPPORTED_INTERFACES',
        message: 'No modelled module-interface input pin was evaluated; this is not a passing review.' });
    }
  }

  const scopeLimitation = reviewedDesignators
    ? ` Only ${reviewed.length} declared components were reviewed; the other ${skippedComponents} were not examined, and no conclusion is drawn about them.`
    : '';
  const familyLimitation = familyOnly.length
    ? ` ${familyOnly.length} components were recognised by family only (no curated profile); no electrical limit was applied to them.`
    : '';
  return {
    schemaVersion: 2, generatedAt: new Date().toISOString(),
    mode: 'deterministic-electrical-proof', projectId: netlist.projectId,
    status: findings.length ? 'ISSUES_FOUND' : unverified.length ? 'REVIEW_REQUIRED' : 'SUPPORTED_RULE_PASSED',
    fingerprint: netlistFingerprint(input), findings, unverified, proposals,
    coverage: { components: netlist.components.length, reviewedComponents: reviewed.length,
      skippedComponents, reviewScope: reviewedDesignators ? [...reviewedDesignators].sort() : null,
      families: summarizeFamilies(reviewed),
      familyOnlyComponents: familyOnly,
      modelledComponents: reviewed.filter(component => profileFor(component)).map(component => component.designator),
      checkedPullups, checkedEnablePins, checkedI2cTargets, checkedInterfacePins, interfaceChecks,
      rules, declaredRails: rails },
    assumptions: config,
    limitation: 'Only the declared rule set is checked. A passing result does not establish whole-board correctness or safety. Profiles are manually curated; no model was used in this proof.' + familyLimitation + scopeLimitation,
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
