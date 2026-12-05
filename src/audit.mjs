import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { classifyComponent, parseResistorOhms, summarizeFamilies } from './families.mjs';

const defaultProfiles = JSON.parse(readFileSync(process.env.BOARDGUARD_PROFILES || new URL('../profiles/parts.json', import.meta.url), 'utf8')).parts;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

// Each rule is opt-in through config.rules. The default keeps the v0.1 behavior
// (pull-up overvoltage only) so archived evidence and older configs stay valid.
export const SUPPORTED_RULES = ['PULLUP_OVERVOLTAGE', 'ENABLE_FLOATING', 'ENABLE_HELD_LOW',
  'TRANSCEIVER_ENABLE_STRAPPED', 'GATE_DEFAULT_ON',
  'I2C_ADDRESS_CONFLICT', 'I2C_PULLUP_MISSING', 'DRIVER_ABS_MAX', 'DRIVER_VIH_MIN',
  'TRANSLATOR_DIRECTION_STRAPPED', 'POWER_RAIL_UNREACHABLE', 'ENABLE_DELAY_CAP_MISWIRED'];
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

function normalizeMechanicalDuplicates(input) {
  if (input === undefined) return new Set();
  if (!Array.isArray(input)) throw new Error('mechanicalDuplicates must be an array of designators.');
  const declared = new Set();
  for (const designator of input) {
    if (typeof designator !== 'string' || !designator) {
      throw new Error('mechanicalDuplicates must contain nonempty designator strings.');
    }
    if (declared.has(designator)) throw new Error(`Duplicate designator in mechanicalDuplicates: ${designator}`);
    declared.add(designator);
  }
  return declared;
}

// options.mechanicalDuplicates lets a caller declare designators that legitimately
// repeat on the PCB because they are mechanical (mounting holes, fiducials): several
// instances share one designator and none of them is connected to a net. Anything
// else keeps the strict one-designator-per-component rule.
export function normalizeNetlist(input, options = {}) {
  const mechanical = normalizeMechanicalDuplicates(options.mechanicalDuplicates);
  const raw = typeof input === 'string' ? JSON.parse(input.replace(/^\uFEFF/, '')) : input;
  if (!object(raw) || raw.version !== '2.0.0' || !object(raw.components) || !Object.keys(raw.components).length) {
    throw new Error('Expected a nonempty JLCEDA 2.0.0 netlist with a components object.');
  }
  const designators = new Set();
  const components = Object.entries(raw.components).map(([id, part]) => {
    if (!object(part) || !object(part.props) || !object(part.pinInfoMap)) {
      throw new Error(`Missing component properties or pinInfoMap: ${id}`);
    }
    const designator = part.props.Designator;
    const mechanicalComponent = mechanical.has(designator);
    if (typeof designator !== 'string' || !designator
      || (designators.has(designator) && !mechanicalComponent)) {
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
    if (mechanicalComponent) {
      const wired = pins.find(pin => pin.net);
      if (wired) {
        throw new Error(`Declared mechanical duplicate ${designator} has a connected pin: ${designator}.${wired.number} -> ${wired.net}`);
      }
    }
    return { id, designator, manufacturerPart: part.props['Manufacturer Part'] || '',
      supplierPart: part.props['Supplier Part'] || '', props: part.props, pins,
      ...(mechanicalComponent ? { mechanical: true } : {}) };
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
  const inScope = component => !reviewedDesignators || reviewedDesignators.has(component.designator);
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
  // 物理连接不能随报告范围缩小。范围外器件仍会加载总线、占用地址或驱动节点。
  for (const component of netlist.components) {
    for (const pin of component.pins) if (pin.net) {
      if (!connections.has(pin.net)) connections.set(pin.net, []);
      connections.get(pin.net).push({ component, pin });
    }
  }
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
  const checkEnableFloating = enabled.has('ENABLE_FLOATING');
  const checkEnableHeldLow = enabled.has('ENABLE_HELD_LOW');
  if (checkEnableFloating || checkEnableHeldLow) {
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
        if (!pin.net) {
          if (checkEnableFloating) {
            findings.push({
              rule: 'ENABLE_FLOATING', severity: 'error',
              component: component.designator, pin: number, pinName: name,
              message: `${component.designator}.${name} has an empty net; the ${profile.manufacturerPart} datasheet states this pin must not be left floating.`,
              qualification: 'Flags only an explicitly empty pin net in the exported netlist; when a net exists this rule does not judge whether its driver is adequate.',
              evidence: profile.enableEvidence || profile.evidence,
            });
          }
          continue;
        }
        if (!checkEnableHeldLow) continue;
        if (rails[pin.net] === 0) {
          findings.push({
            rule: 'ENABLE_HELD_LOW', severity: 'error',
            component: component.designator, pin: number, pinName: name, net: pin.net,
            method: 'net-is-ground',
            message: `${component.designator}.${name} is tied to ${pin.net}, a declared 0 V rail; the chip cannot leave reset.`,
            qualification: 'A net connected to a declared 0 V rail is held low in every operating state; this rule does not model internal pull-ups or external programming.',
            evidence: profile.enableEvidence || profile.evidence,
          });
          continue;
        }
        const peers = (connections.get(pin.net) || []).filter(peer => peer.pin !== pin);
        let hasPullHigh = false;
        let hasPullLow = false;
        let unknown = false;
        for (const peer of peers) {
          const other = peer.component.pins.find(candidate => candidate.number !== peer.pin.number);
          const family = classifyComponent(peer.component).family;
          if (family === 'switch' || family === 'testpoint' || family === 'connector') continue;
          if (family === 'capacitor') {
            if (other?.net && rails[other.net] !== 0) unknown = true;
            continue;
          }
          if (family === 'resistor') {
            const otherNet = other?.net || '';
            if (rails[otherNet] === 0) hasPullLow = true;
            else if (Number.isFinite(rails[otherNet]) && rails[otherNet] > 0) hasPullHigh = true;
            else unknown = true;
            continue;
          }
          const peerProfile = profileFor(peer.component);
          if (peerProfile?.outputPins?.[peer.pin.number]) hasPullHigh = true;
          else if (family === 'ic' || family === 'transistor') unknown = true;
        }
        if (hasPullLow && !hasPullHigh && !unknown) {
          const resistor = peers.find(peer => classifyComponent(peer.component).family === 'resistor'
            && rails[peer.component.pins.find(candidate => candidate.number !== peer.pin.number)?.net] === 0);
          findings.push({
            rule: 'ENABLE_HELD_LOW', severity: 'error',
            component: component.designator, pin: number, pinName: name, net: pin.net,
            method: 'pull-down-only', resistor: resistor?.component.designator || null,
            message: `${component.designator}.${name} is pulled to ground${resistor ? ` through ${resistor.component.designator}` : ''} with no path to a supply rail; the chip stays disabled.`,
            qualification: 'Judges only the exported netlist topology: a pull-down with no resistor or modelled driver to a declared positive rail. Buttons, test points and capacitors are ignored.',
            evidence: profile.enableEvidence || profile.evidence,
          });
        }
      }
    }
    if (!checkedEnablePins) {
      unverified.push({ code: 'NO_SUPPORTED_ENABLE_PINS',
        message: 'No profiled pin with a not-floating requirement was evaluated; this is not a passing review.' });
    }
  }

  // A capacitor between an enable/reset pin and anything but the 0 V rail defeats
  // the intended RC delay: the pin is no longer held by a time constant to ground,
  // and edges on the other net couple into the enable pin. Real board that exposed
  // this: a 1 uF EN delay cap moved from GND to the MCU BOOT net.
  let checkedDelayCaps = 0;
  if (enabled.has('ENABLE_DELAY_CAP_MISWIRED')) {
    for (const component of reviewed) {
      const profile = profileFor(component);
      if (!profile?.notFloatingPins) continue;
      for (const [number, name] of Object.entries(profile.notFloatingPins)) {
        const pin = component.pins.find(candidate => candidate.number === number);
        if (!pin || pin.name !== name) continue;
        if (!pin.net) continue;
        const peers = connections.get(pin.net) || [];
        const capacitors = [];
        let hasPullHigh = false;
        for (const peer of peers) {
          const other = peer.component.pins.find(candidate => candidate.number !== peer.pin.number);
          const family = classifyComponent(peer.component).family;
          if (family === 'capacitor') {
            if (!other?.net) continue;
            if (rails[other.net] === 0) checkedDelayCaps++;
            else capacitors.push({ designator: peer.component.designator, otherNet: other.net });
            continue;
          }
          if (family === 'resistor' && Number.isFinite(rails[other?.net]) && rails[other.net] > 0) hasPullHigh = true;
        }
        // Only an RC-delay topology (enable pin with a pull-up and a capacitor) is judged;
        // a floating enable pin belongs to ENABLE_FLOATING and a bare cap has no delay intent.
        if (!hasPullHigh || !capacitors.length) continue;
        for (const capacitor of capacitors) {
          checkedDelayCaps++;
          const otherVoltage = rails[capacitor.otherNet];
          const otherPeers = (connections.get(capacitor.otherNet) || [])
            .filter(peer => peer.component.designator !== capacitor.designator);
          const icPeers = otherPeers.filter(peer => ['ic', 'transistor'].includes(classifyComponent(peer.component).family));
          const drivenPeers = otherPeers.filter(peer => profileFor(peer.component)?.outputPins?.[peer.pin.number]);
          if (Number.isFinite(otherVoltage) && otherVoltage > 0) {
            findings.push({
              rule: 'ENABLE_DELAY_CAP_MISWIRED', severity: 'error',
              component: component.designator, pin: number, pinName: name, net: pin.net,
              capacitor: capacitor.designator, otherNet: capacitor.otherNet, otherVoltage,
              method: 'cap-to-supply-rail',
              message: `${component.designator}.${name} has an RC delay capacitor ${capacitor.designator} whose other terminal goes to ${capacitor.otherNet} (${otherVoltage} V) instead of 0 V; the intended power-on delay no longer holds.`,
              qualification: 'Judges only the exported topology: a profiled enable/reset pin that has a pull-up and a capacitor, where the capacitor returns to a declared positive rail. Capacitance, tolerance and timing are not modeled.',
              evidence: profile.enableEvidence || profile.evidence,
            });
            continue;
          }
          if (drivenPeers.length || icPeers.length) {
            const names = (drivenPeers.length ? drivenPeers : icPeers)
              .map(peer => `${peer.component.designator}.${peer.pin.name}`).sort();
            findings.push({
              rule: 'ENABLE_DELAY_CAP_MISWIRED', severity: 'error',
              component: component.designator, pin: number, pinName: name, net: pin.net,
              capacitor: capacitor.designator, otherNet: capacitor.otherNet, coupledPins: names.slice(0, 4),
              method: 'cap-to-signal-net',
              message: `${component.designator}.${name} has an RC delay capacitor ${capacitor.designator} whose other terminal goes to ${capacitor.otherNet} (${names.slice(0, 3).join(', ')}) instead of 0 V; edges on that signal couple into ${name} and the power-on delay is defeated.`,
              qualification: 'Judges only the exported topology: a profiled enable/reset pin that has a pull-up and a capacitor returning to a net carrying IC pins. Signal integrity, amplitude of the coupling and timing are not simulated.',
              evidence: profile.enableEvidence || profile.evidence,
            });
            continue;
          }
          unverified.push({ code: 'ENABLE_DELAY_CAP_UNVERIFIED', component: component.designator, pin: number,
            net: pin.net, otherNet: capacitor.otherNet,
            message: `${name} has an RC delay capacitor returning to ${capacitor.otherNet}, which carries no IC pin and is not a declared rail; the intended reference cannot be decided from the netlist.` });
        }
      }
    }
    if (!checkedDelayCaps) {
      unverified.push({ code: 'NO_SUPPORTED_DELAY_CAPS',
        message: 'No profiled enable/reset pin with a pull-up and a non-ground capacitor was evaluated; this is not a passing review.' });
    }
  }

  let checkedEnableStraps = 0;
  if (enabled.has('TRANSCEIVER_ENABLE_STRAPPED')) {
    for (const component of reviewed) {
      const profile = profileFor(component);
      if (!profile?.enablePins) continue;
      for (const [number, spec] of Object.entries(profile.enablePins)) {
        const pin = component.pins.find(candidate => candidate.number === number);
        if (!pin || pin.name !== spec.name) {
          unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: component.designator, pin: number,
            message: `Profile expects pin ${number} to be ${spec.name}.` });
          continue;
        }
        if (!pin.net) continue;
        checkedEnableStraps++;
        const voltage = rails[pin.net];
        if (!Number.isFinite(voltage)) continue;
        const inactive = spec.activeLevel === 'low' ? voltage > 0 : voltage === 0;
        if (!inactive) continue;
        findings.push({
          rule: 'TRANSCEIVER_ENABLE_STRAPPED', severity: 'error',
          component: component.designator, pin: number, pinName: pin.name, net: pin.net, voltage,
          message: `${component.designator}.${pin.name} is tied to ${pin.net} (${voltage} V); the ${spec.inactiveEffect}.`,
          qualification: 'Judges only a direct tie to a declared rail. A net driven by a modelled controller passes, even if its reset state is not modeled.',
          evidence: profile.evidence,
        });
      }
    }
    if (!checkedEnableStraps) {
      unverified.push({ code: 'NO_SUPPORTED_ENABLE_STRAPS',
        message: 'No profiled transceiver enable pin was tied to a declared rail; this is not a passing review.' });
    }
  }

  let checkedGatePins = 0;
  let checkedPmosGates = 0;
  if (enabled.has('GATE_DEFAULT_ON')) {
    for (const component of reviewed) {
      const profile = profileFor(component);
      if (profile?.kind !== 'mosfet' || !Number.isFinite(profile.gateThresholdMax)) continue;
      // 两个约定：P 沟道开关的默认导通条件与 N 沟道相反（栅极被拉到 0 V、源极在正轨上）；
      // 另外部分供应商手册只印 G/S/D 而不印引脚编号，这类 profile 按名称定位引脚。
      const channel = profile.channel === 'p' ? 'p' : 'n';
      const gatePinNumber = profile.gatePin
        ?? component.pins.find(candidate => candidate.name === profile.gatePinName)?.number;
      const gate = component.pins.find(candidate => candidate.number === gatePinNumber);
      if (!gate || gate.name !== profile.gatePinName) {
        unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: component.designator, pin: gatePinNumber,
          message: `Profile expects pin ${gatePinNumber} to be ${profile.gatePinName}.` });
        continue;
      }
      if (!gate.net) continue;
      checkedGatePins++;
      const peers = (connections.get(gate.net) || []).filter(peer => peer.pin !== gate);
      let pullHigh = null;
      let pullLow = false;
      let unknown = false;
      for (const peer of peers) {
        const family = classifyComponent(peer.component).family;
        if (family === 'resistor') {
          const other = peer.component.pins.find(candidate => candidate.number !== peer.pin.number);
          const otherNet = other?.net || '';
          if (rails[otherNet] === 0) pullLow = true;
          else if (Number.isFinite(rails[otherNet]) && rails[otherNet] > 0) {
            pullHigh = { resistor: peer.component.designator, net: otherNet, voltage: rails[otherNet] };
          } else {
            const driven = (connections.get(otherNet) || []).some(candidate =>
              profileFor(candidate.component)?.outputPins?.[candidate.pin.number]);
            if (!driven) unknown = true;
          }
          continue;
        }
        if (profileFor(peer.component)?.outputPins?.[peer.pin.number]) continue;
        if (family === 'ic' || family === 'transistor') unknown = true;
      }
      if (channel === 'p') {
        // P 沟道：栅极被钉在 0 V（或经电阻下拉）且没有上拉、也没有未建模对端时，
        // Vgs = -Vsupply，超过 |VGS(th)| 即导通；控制网络浮空也关不掉它。
        const gateHeldLow = rails[gate.net] === 0 || pullLow;
        if (gateHeldLow && !pullHigh && !unknown) {
          const sourcePinNumber = profile.sourcePin
            ?? component.pins.find(candidate => candidate.name === profile.sourcePinName)?.number;
          const sourcePin = component.pins.find(candidate => candidate.number === sourcePinNumber);
          const sourceVoltage = sourcePin && rails[sourcePin.net];
          // 栅-源之间有齐纳/二极管钳位是反向保护这类「故意常通」的典型接法（靠输入反接时
          // 把 Vgs 拉回 0 来关断），不作为缺陷；只有光秃秃被拉到 0 V 的栅极才判默认导通。
          const gateSourceClamp = peers.some(peer => {
            const family = classifyComponent(peer.component).family;
            if (!['diode', 'led', 'transistor'].includes(family)) return false;
            const other = peer.component.pins.find(candidate => candidate.number !== peer.pin.number);
            return Boolean(other?.net) && other.net === sourcePin?.net;
          });
          if (gateSourceClamp) continue;
          if (Number.isFinite(sourceVoltage) && sourceVoltage > profile.gateThresholdMax) {
            checkedPmosGates++;
            findings.push({
              rule: 'GATE_DEFAULT_ON', severity: 'error', method: 'pmos-gate-tied-low',
              component: component.designator, pin: gate.number, pinName: profile.gatePinName, net: gate.net,
              sourcePin: profile.sourcePinName, sourceNet: sourcePin.net, sourceVoltage,
              threshold: profile.gateThresholdMax,
              message: `${component.designator}.${profile.gatePinName} is held at 0 V with no pull-up; the P-channel MOSFET sees Vgs = -${sourceVoltage} V against ${sourcePin.net} and conducts whenever the board is powered.`,
              qualification: 'Judges only the exported gate bias network of a P-channel switch. A deliberate always-on path (for example reverse-polarity protection whose gate resistor lands on a different net) is not reported; switching behaviour and gate charge are not simulated.',
              evidence: profile.evidence,
            });
          }
        }
        continue;
      }
      const source = component.pins.find(pin => pin.number === profile.sourcePin && pin.name === profile.sourcePinName);
      const sourceVoltage = source && rails[source.net];
      if (pullHigh && !pullLow && !unknown && !Number.isFinite(sourceVoltage)) {
        unverified.push({ code: 'UNVERIFIED_GATE_SOURCE', component: component.designator, pin: gate.number,
          net: gate.net, message: 'Gate bias is known but the source potential is not; VGS cannot be established.' });
      }
      if (pullHigh && !pullLow && !unknown && Number.isFinite(sourceVoltage)
        && pullHigh.voltage - sourceVoltage > profile.gateThresholdMax) {
        findings.push({
          rule: 'GATE_DEFAULT_ON', severity: 'error',
          component: component.designator, pin: profile.gatePin, pinName: profile.gatePinName, net: gate.net,
          resistor: pullHigh.resistor, biasNet: pullHigh.net, biasVoltage: pullHigh.voltage,
          threshold: profile.gateThresholdMax,
            sourceVoltage, gateSourceVoltage: pullHigh.voltage - sourceVoltage,
          message: `${component.designator}.${profile.gatePinName} is pulled to ${pullHigh.net} (${pullHigh.voltage} V) through ${pullHigh.resistor} with no pull-down; the MOSFET conducts whenever the control net is undriven.`,
          qualification: 'Judges only the exported gate bias network. A series resistor to a modelled driver is treated as the control path, not as a bias.',
          evidence: profile.evidence,
        });
      }
    }
    if (!checkedGatePins) {
      unverified.push({ code: 'NO_SUPPORTED_GATE_PINS',
        message: 'No profiled MOSFET gate net was evaluated; this is not a passing review.' });
    }
  }

  // Supply reachability: a part can be electrically correct pin by pin and still be
// dead in one declared operating mode because one of its supplies lives on a rail
// that mode does not power. Real board that exposed this: a level shifter's VCCB
// moved from the system 5 V rail to the buck rail, which is unpowered in USB-backup.
  // The modes are declared by the reviewer (config.powerModes); we never infer them.
  let checkedSupplyPins = 0;
  if (enabled.has('POWER_RAIL_UNREACHABLE')) {
    const modes = config.powerModes;
    if (!object(modes) || !Object.keys(modes).length) {
      unverified.push({ code: 'NO_POWER_MODES',
        message: 'config.powerModes is not declared; supply reachability cannot be judged, so no rail is called unpowered.' });
    } else {
      const declaredModes = [];
      for (const [modeName, mode] of Object.entries(modes)) {
        if (!object(mode) || !Array.isArray(mode.activeRails)) {
          unverified.push({ code: 'POWER_MODE_UNDECLARED', mode: modeName,
            message: `Power mode ${modeName} has no activeRails list; it is not used to judge supply reachability.` });
          continue;
        }
        declaredModes.push([modeName, mode]);
      }
      for (const component of reviewed) {
        const profile = profileFor(component);
        if (!profile?.supplyPins) continue;
        for (const [number, spec] of Object.entries(profile.supplyPins)) {
          const pin = component.pins.find(candidate => candidate.number === number);
          if (!pin || pin.name !== spec.name) {
            unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: component.designator, pin: number,
              message: `Profile expects pin ${number} to be ${spec.name}.` });
            continue;
          }
          if (!pin.net) {
            unverified.push({ code: 'UNVERIFIED_SUPPLY', component: component.designator, pin: number,
              message: `${component.designator}.${spec.name} has an empty net; its supply cannot be traced.` });
            continue;
          }
          checkedSupplyPins++;
          // 电源/稳压器是轨的来源，按设计只在对应模式下工作（例如 12 V 降压在 USB 备用模式下本就不该有电）。
          // profile 用 modeScopedSupply 声明这类器件；只有“所有声明模式都不给它供电”才算缺陷。
          // 其余器件（电平转换器、传感器、MCU）默认必须在每个声明模式下都有电，缺一个模式就报。
          const modeScoped = spec.modeScoped === true || profile.modeScopedSupply === true;
          const poweredModes = declaredModes
            .filter(([, mode]) => mode.activeRails.includes(pin.net))
            .map(([modeName]) => modeName);
          if (modeScoped) {
            if (poweredModes.length) continue;
            findings.push({
              rule: 'POWER_RAIL_UNREACHABLE', severity: 'error', modeScoped: true,
              component: component.designator, pin: number, pinName: spec.name, net: pin.net, mode: null,
              modes: declaredModes.map(([modeName]) => modeName),
              message: `${component.designator}.${spec.name} is supplied from ${pin.net}, which no declared power mode powers; this side is dead in every declared mode.`,
              qualification: 'Judges only the declared power modes. A mode-scoped part is reported only when every declared mode leaves its rail unpowered; converter dropout, sequencing and back-feed through I/O are not modeled.',
              evidence: spec.evidence || profile.supplyEvidence || profile.evidence,
            });
            continue;
          }
          for (const [modeName] of declaredModes) {
            if (poweredModes.includes(modeName)) continue;
            findings.push({
              rule: 'POWER_RAIL_UNREACHABLE', severity: 'error',
              component: component.designator, pin: number, pinName: spec.name, net: pin.net, mode: modeName,
              message: `${component.designator}.${spec.name} is supplied from ${pin.net}, which is not active in declared power mode "${modeName}"; this rail side is unpowered in that mode.`,
              qualification: 'Judges only the declared power modes: a rail missing from activeRails is treated as unpowered in that mode. Converter dropout, sequencing, back-feed through I/O and brown-out behaviour are not modeled.',
              evidence: spec.evidence || profile.supplyEvidence || profile.evidence,
            });
          }
        }
      }
      if (!checkedSupplyPins) {
        unverified.push({ code: 'NO_SUPPORTED_SUPPLY_PINS',
          message: 'No profiled multi-rail supply pin was evaluated; this is not a passing review.' });
      }
    }
  }

  let checkedI2cTargets = 0;
  if (enabled.has('I2C_ADDRESS_CONFLICT')) {
    const targets = [];
    const unresolvedTargets = [];
    for (const component of netlist.components) {
      const profile = profileFor(component);
      if (profile?.kind !== 'i2c-target') continue;
      const scoped = inScope(component);
      const unknown = item => { if (scoped) unverified.push(item); unresolvedTargets.push(component); };
      const pinOf = (number, name) => {
        const pin = component.pins.find(candidate => candidate.number === number);
        if (!pin || pin.name !== name) {
          unknown({ code: 'PIN_PROFILE_MISMATCH', component: component.designator, pin: number,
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
        unknown({ code: 'UNVERIFIED_SUPPLY', component: component.designator,
          message: 'Declared supply for this I2C target is missing or outside the datasheet range.' });
        continue;
      }
      if (!sda.net || !scl.net || !address.net) {
        unknown({ code: 'I2C_ADDRESS_UNRESOLVED', component: component.designator, net: address.net,
          message: 'SDA, SCL or the address pin is unconnected; the target address cannot be resolved.' });
        continue;
      }
      const role = rails[address.net] === 0 ? 'gnd'
        : address.net === supply.net ? 'vplus'
          : address.net === sda.net ? 'sda'
            : address.net === scl.net ? 'scl' : null;
      const resolved = role && profile.addressOptions?.[role];
      if (!resolved) {
        // The address pin may sit on a net that is neither a rail nor a bus line but
        // still carries IC pins, so its logic level is decided at run time (a real
        // board had ADD0 wired to the open-drain ALERT net). Both levels are then
        // possible; only the level that collides with another target is reported.
        const signalPeers = (connections.get(address.net) || [])
          .filter(peer => peer.component.designator !== component.designator)
          .filter(peer => ['ic', 'transistor'].includes(classifyComponent(peer.component).family));
        const lowAddress = profile.addressOptions?.gnd;
        const highAddress = profile.addressOptions?.vplus;
        if (signalPeers.length && lowAddress && highAddress) {
          if (scoped) checkedI2cTargets++;
          targets.push({
            component, sda: sda.net, scl: scl.net, addresses: [lowAddress, highAddress], ambiguous: true,
            addressNet: address.net, addressPin: address.number, addressOptions: profile.addressOptions,
            supplyNet: supply.net, role: null, evidence: profile.evidence,
          });
          continue;
        }
        unknown({ code: 'I2C_ADDRESS_UNRESOLVED', component: component.designator, net: address.net,
          message: 'The address pin net is not a declared 0 V rail, the supply net, or this device\'s own SDA/SCL net.' });
        continue;
      }
      if (scoped) checkedI2cTargets++;
      targets.push({
        component, sda: sda.net, scl: scl.net, addresses: [resolved], address: resolved, ambiguous: false,
        addressNet: address.net, addressPin: address.number, addressOptions: profile.addressOptions,
        supplyNet: supply.net, role, evidence: profile.evidence,
      });
    }
    const groups = new Map();
    const ambiguousTargets = [];
    for (const target of targets) {
      if (target.ambiguous) { ambiguousTargets.push(target); continue; }
      const key = `${target.sda}\u0000${target.scl}\u0000${target.address}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(target);
    }
    const zeroRailCandidates = Object.entries(rails)
      .filter(([, voltage]) => voltage === 0)
      .map(([net]) => ({ net, pins: connections.get(net)?.length || 0 }))
      .filter(rail => rail.pins > 0)
      .sort((a, b) => b.pins - a.pins || a.net.localeCompare(b.net));
    for (const group of groups.values()) {
      if (group.length < 2 || !group.some(target => inScope(target.component))) continue;
      const components = group.map(target => target.component.designator).sort();
      findings.push({
        rule: 'I2C_ADDRESS_CONFLICT', severity: 'error',
        key: `I2C_ADDRESS_CONFLICT|${components.join('+')}|${group[0].sda}/${group[0].scl}@${group[0].address}`,
        components, address7Bit: group[0].address, sdaNet: group[0].sda, sclNet: group[0].scl,
        message: `${components.join(', ')} share ${group[0].sda}/${group[0].scl} and all respond to ${group[0].address}.`,
        qualification: 'Conflict holds only for populated targets on one declared bus segment with no multiplexer or isolation modeled; bus signalling is not simulated.',
        evidence: group[0].evidence,
      });
      // A second, still bounded repair family: when exactly two resolved targets
      // collide on one bus and one of them has its address pin tied to a declared
      // rail, flipping that pin to the opposite declared level gives an address no
      // other target on the bus uses. Only one such proposal per bus is emitted.
      if (group.length !== 2) continue;
      const busTargets = targets.filter(target => target.sda === group[0].sda && target.scl === group[0].scl);
      const busNets = new Set([group[0].sda, group[0].scl]);
      const busPeers = [...connections.get(group[0].sda) || [], ...connections.get(group[0].scl) || []];
      const unknownPeer = busPeers.some(({ component }) => {
        if (targets.some(target => target.component === component)) return false;
        const family = classifyComponent(component).family;
        return ['ic', 'transistor', 'connector', 'unknown'].includes(family)
          && profileFor(component)?.kind !== 'digital-module';
      });
      if (unknownPeer || unresolvedTargets.some(component => component.pins.some(pin => busNets.has(pin.net)))) {
        unverified.push({ code: 'REPAIR_REQUIRES_REVIEW', net: group[0].sda,
          message: 'Unresolved or off-board bus participants prevent proving a spare address.' });
        continue;
      }
      const usedAddresses = new Set();
      for (const target of busTargets) for (const address of target.addresses) usedAddresses.add(address);
      const ordered = [...group].sort((a, b) => a.component.designator.localeCompare(b.component.designator));
      for (const target of ordered) {
        if (!inScope(target.component)) continue;
        if (target.role !== 'gnd' && target.role !== 'vplus') continue;
        if (!target.addressOptions || !target.addressPin) continue;
        const altRole = target.role === 'gnd' ? 'vplus' : 'gnd';
        const altAddress = target.addressOptions[altRole];
        if (!altAddress || usedAddresses.has(altAddress)) continue;
        const toNet = target.role === 'gnd' ? target.supplyNet : zeroRailCandidates[0]?.net;
        if (!toNet || toNet === target.addressNet) continue;
        proposals.push({
          kind: 'relocate-address-pin', componentId: target.component.id,
          component: target.component.designator, pin: target.addressPin,
          fromNet: target.addressNet, toNet, toAddress: altAddress,
          busSda: group[0].sda, busScl: group[0].scl, address7Bit: group[0].address,
          expectedFingerprint: netlistFingerprint(input),
          reason: `把 ${target.component.designator} 的地址脚 ${target.addressPin} 从 ${target.addressNet} 改到 ${toNet}：地址 ${group[0].address} → ${altAddress}，同总线没有其他目标占用 ${altAddress}。`,
          evidence: target.evidence,
        });
        break;
      }
    }
    const reportedAmbiguous = new Set();
    const resolvedAmbiguous = new Set();
    for (const target of ambiguousTargets) {
      for (const other of targets) {
        if (other === target) continue;
        if (!inScope(target.component) && !inScope(other.component)) continue;
        if (other.sda !== target.sda || other.scl !== target.scl) continue;
        for (const address of target.addresses) {
          if (!other.addresses.includes(address)) continue;
          const components = [target.component.designator, other.component.designator].sort();
          const key = `${components.join('\u0000')}\u0000${address}`;
          resolvedAmbiguous.add(target.component.designator);
          if (reportedAmbiguous.has(key)) continue;
          reportedAmbiguous.add(key);
          findings.push({
            rule: 'I2C_ADDRESS_CONFLICT', severity: 'error',
            components, address7Bit: address, sdaNet: target.sda, sclNet: target.scl,
            method: 'ambiguous-address-pin', ambiguousComponents: [target.component.designator],
            message: `${target.component.designator} answers ${address} on ${target.sda}/${target.scl} when ${target.addressNet} (its address pin net) is at one of two possible levels, colliding with ${components.find(name => name !== target.component.designator)}; the net carries IC pins but is not a declared rail or bus line.`,
            qualification: 'The address pin sits on a net that is neither a declared rail nor a bus line but does carry IC pins, so both logic levels are possible; only the level that collides with another target on the same segment is reported. Pull-up strength, open-drain behaviour during faults and bus timing are not simulated.',
            evidence: target.evidence,
          });
        }
      }
    }
    for (const target of ambiguousTargets) {
      if (!inScope(target.component)) continue;
      if (resolvedAmbiguous.has(target.component.designator)) continue;
      unverified.push({ code: 'I2C_ADDRESS_UNRESOLVED', component: target.component.designator, net: target.addressNet,
        message: `The address pin net ${target.addressNet} carries IC pins but is neither a declared rail nor a bus line; the target can answer ${target.addresses.join(' or ')}, which does not collide with any other resolved target.` });
    }
    if (!checkedI2cTargets) {
      unverified.push({ code: 'NO_SUPPORTED_I2C_TARGETS',
        message: 'No profiled I2C target was resolved on a declared bus segment; this is not a passing review.' });
    }
  }

  let checkedI2cBusLines = 0;
  if (enabled.has('I2C_PULLUP_MISSING')) {
    const buses = new Map();
    for (const component of reviewed) {
      const profile = profileFor(component);
      if (profile?.kind !== 'i2c-target') continue;
      const pinOf = (number, name) => {
        const pin = component.pins.find(candidate => candidate.number === number);
        return pin && pin.name === name ? pin : null;
      };
      const sda = pinOf(profile.sdaPin, profile.sdaPinName);
      const scl = pinOf(profile.sclPin, profile.sclPinName);
      if (!sda?.net || !scl?.net) continue;
      const key = `${sda.net}\u0000${scl.net}`;
      if (!buses.has(key)) buses.set(key, { sda: sda.net, scl: scl.net, targets: [], profile });
      buses.get(key).targets.push(component.designator);
    }
    for (const bus of buses.values()) {
      for (const line of ['sda', 'scl']) {
        checkedI2cBusLines++;
        const peers = connections.get(bus[line]) || [];
        const hasPullup = peers.some(peer => {
          if (classifyComponent(peer.component).family !== 'resistor') return false;
          const other = peer.component.pins.find(candidate => candidate.number !== peer.pin.number);
          return other?.net && Number.isFinite(rails[other.net]) && rails[other.net] > 0;
        });
        if (hasPullup) continue;
        const hasConnector = peers.some(peer => classifyComponent(peer.component).family === 'connector');
        if (hasConnector && config.allowOffBoardPullups === true) {
          unverified.push({ code: 'I2C_PULLUP_UNVERIFIED', net: bus[line], components: bus.targets,
            message: `${bus[line]} has no on-board pull-up and reaches a connector; allowOffBoardPullups is set, so an off-board pull-up is assumed rather than proven.` });
          continue;
        }
        findings.push({
          rule: 'I2C_PULLUP_MISSING', severity: 'error',
          components: bus.targets, net: bus[line],
          message: `${bus[line]} has no resistor to a declared positive rail; ${bus.targets.join(', ')} require a pull-up on this line.`,
          qualification: 'Tests only for one resistor from the line to a declared positive rail. Internal pull-ups, off-board pull-ups and resistor value limits are not modelled.',
          evidence: bus.profile.pullupEvidence || bus.profile.evidence,
        });
      }
    }
    if (!checkedI2cBusLines) {
      unverified.push({ code: 'NO_SUPPORTED_I2C_BUSES',
        message: 'No I2C bus with two named lines was resolved; this is not a passing review.' });
    }
  }

  let checkedInterfacePins = 0;
  let checkedInputHighPins = 0;
  const interfaceChecks = [];
  const checkAbsMax = enabled.has('DRIVER_ABS_MAX');
  const checkVihMin = enabled.has('DRIVER_VIH_MIN');
  if (checkAbsMax || checkVihMin) {
    const driverOnNet = (net, exclude) => {
      let self = null;
      for (const { component, pin } of connections.get(net) || []) {
        const candidate = profileFor(component);
        if (!candidate?.outputPins?.[pin.number] || candidate.outputPins[pin.number] !== pin.name) continue;
        const supplyPin = candidate.outputSupplyPin || candidate.supplyPin;
        const supply = component.pins.find(item => item.number === supplyPin);
        const voltage = supply && rails[supply.net];
        if (!Number.isFinite(voltage)) continue;
        const entry = { component, pin, voltage, rail: supply.net };
        if (exclude && component === exclude.component && pin === exclude.pin) { self = entry; continue; }
        return entry;
      }
      // 双向 GPIO 的输出能力不是当前引脚实际高电平的证据，禁止自驱动证明自身通过。
      return null;
    };
    const highZ = peer => ['capacitor', 'testpoint', 'switch'].includes(classifyComponent(peer.component).family);

    for (const module of reviewed) {
      const profile = profileFor(module);
      const targetKinds = ['module-interface', 'digital-input', 'digital-module'];
      if (!profile || !targetKinds.includes(profile.kind) || !profile.inputPins) continue;
      let vcc;
      if (profile.supplyNet) vcc = rails[profile.supplyNet];
      else {
        const supplyPin = module.pins.find(candidate => candidate.number === profile.supplyPin);
        vcc = supplyPin && rails[supplyPin.net];
      }
      if (!Number.isFinite(vcc) || vcc < profile.supplyMin || vcc > profile.supplyMax) {
        unverified.push({ code: 'UNVERIFIED_SUPPLY', component: module.designator,
          message: 'Declared supply for this interface is missing or outside the datasheet range.' });
        continue;
      }
      const absLimit = checkAbsMax && Number.isFinite(profile.inputAbsMaxAboveSupply)
        ? Number((vcc + profile.inputAbsMaxAboveSupply).toFixed(9)) : null;
      const vihLimit = checkVihMin
        ? (Number.isFinite(profile.inputHighMin) ? profile.inputHighMin
          : Number.isFinite(profile.inputHighMinSupplyRatio)
            ? Number((vcc * profile.inputHighMinSupplyRatio).toFixed(9)) : null)
        : null;
      if (absLimit === null && vihLimit === null) continue;
      for (const [number, name] of Object.entries(profile.inputPins)) {
        const pin = module.pins.find(candidate => candidate.number === number);
        if (!pin || pin.name !== name) {
          unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: module.designator, pin: number,
            message: `Profile expects pin ${number} to be ${name}.` });
          continue;
        }
        if (!pin.net) continue;
        const peers = (connections.get(pin.net) || []).filter(peer => peer.pin !== pin);
        const record = { component: module.designator, pin: number, pinName: name, net: pin.net, vcc };
        if (absLimit !== null) { record.limit = absLimit; record.absLimit = absLimit; }
        if (vihLimit !== null) record.inputHighMin = vihLimit;
        const direct = driverOnNet(pin.net, { component: module, pin });
        const resistors = peers.filter(peer => parseResistorOhms(peer.component.props.Value) !== null);
        let voltage = null;
        if (direct && peers.every(peer => (peer.component === direct.component && peer.pin.number === direct.pin.number)
          || !profileFor(peer.component)?.outputPins?.[peer.pin.number])) {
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
        } else if (!direct && resistors.length === 1
          && peers.every(peer => peer === resistors[0] || highZ(peer))) {
          const series = resistors[0];
          const other = series.component.pins.find(candidate => candidate.number !== series.pin.number);
          const source = other?.net ? driverOnNet(other.net) : null;
          if (source) {
            voltage = source.voltage;
            Object.assign(record, { method: 'series-resistor', voltage,
              driver: { component: source.component.designator, pin: source.pin.number, rail: source.rail },
              seriesResistor: { component: series.component.designator, ohms: parseResistorOhms(series.component.props.Value) } });
          }
        }
        if (voltage === null) {
          record.method = 'not-evaluated';
          unverified.push({ code: 'UNVERIFIED_INPUT_VOLTAGE', component: module.designator, pin: number, net: pin.net,
            message: 'The input limit is known, but the full exported topology does not establish a driver high level.' });
          interfaceChecks.push(record);
          continue;
        }
        if (absLimit !== null) checkedInterfacePins++;
        if (vihLimit !== null) checkedInputHighPins++;
        let verdict = 'WITHIN';
        if (absLimit !== null) {
          record.margin = Number((absLimit - voltage).toFixed(9));
          if (voltage > absLimit) {
            verdict = 'EXCEEDS';
            findings.push({
              rule: 'DRIVER_ABS_MAX', severity: 'error',
              component: module.designator, pin: number, pinName: name, net: pin.net,
              voltage, limit: absLimit, margin: record.margin, method: record.method,
              driver: record.driver, divider: record.divider, seriesResistor: record.seriesResistor,
              message: `${pin.net} reaches ${voltage} V at ${module.designator}.${name}; ${profile.manufacturerPart || profile.deviceName} limits any input to VCC+${profile.inputAbsMaxAboveSupply} V, i.e. ${absLimit} V at a ${vcc} V supply.`,
              qualification: 'The high level is computed from the declared driver rail and, when present, a two-resistor divider or one series resistor; transients, loading and the module input structure are not simulated.',
              evidence: profile.evidence,
            });
          }
        }
        if (vihLimit !== null) {
          record.inputHighMargin = Number((voltage - vihLimit).toFixed(9));
          if (voltage < vihLimit) {
            verdict = 'BELOW_MIN';
            const ruleText = Number.isFinite(profile.inputHighMin)
              ? `${profile.inputHighMin} V` : `${profile.inputHighMinSupplyRatio} x ${vcc} V`;
            const limitText = Number.isFinite(profile.inputHighMin)
              ? ruleText : `${vihLimit} V (${ruleText})`;
            findings.push({
              rule: 'DRIVER_VIH_MIN', severity: 'error',
              component: module.designator, pin: number, pinName: name, net: pin.net,
              voltage, limit: vihLimit, margin: record.inputHighMargin, method: record.method,
              driver: record.driver, divider: record.divider, seriesResistor: record.seriesResistor,
              message: `${pin.net} reaches only ${voltage} V at ${module.designator}.${name}; ${profile.manufacturerPart || profile.deviceName} needs at least ${limitText} for a logic high.`,
              qualification: 'The high level is computed from the declared driver rail and, when present, a series resistor or two-resistor divider; output drop, bus loading and rise time are not simulated.',
              evidence: profile.evidence,
            });
          }
        }
        record.verdict = verdict;
        interfaceChecks.push(record);
      }
    }
    if (checkAbsMax && !checkedInterfacePins) {
      unverified.push({ code: 'NO_SUPPORTED_INTERFACES',
        message: 'No modelled interface input pin with an absolute-maximum limit was evaluated; this is not a passing review.' });
    }
    if (checkAbsMax) {
      // 另一类输入的绝对上限与供电无关：手册直接把引脚电压限在 ±X V（例如音频功放输入 ±0.4 V）。
      // 这类引脚上没有“VCC+N”可算，只按已声明轨或已建模驱动器给出的电平判。
      for (const module of reviewed) {
        const profile = profileFor(module);
        if (!profile?.inputPins || !Number.isFinite(profile.inputAbsMaxVolts)) continue;
        const limit = profile.inputAbsMaxVolts;
        for (const [number, name] of Object.entries(profile.inputPins)) {
          const pin = module.pins.find(candidate => candidate.number === number);
          if (!pin || pin.name !== name) {
            unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: module.designator, pin: number,
              message: `Profile expects pin ${number} to be ${name}.` });
            continue;
          }
          if (!pin.net) continue;
          const declared = rails[pin.net];
          const direct = Number.isFinite(declared) ? null : driverOnNet(pin.net, { component: module, pin });
          const record = { component: module.designator, pin: number, pinName: name, net: pin.net, limit,
            method: Number.isFinite(declared) ? 'declared-rail' : direct ? 'direct' : 'not-evaluated' };
          const voltage = Number.isFinite(declared) ? declared : direct ? direct.voltage : null;
          if (!Number.isFinite(voltage)) {
            unverified.push({ code: 'UNVERIFIED_INPUT_VOLTAGE', component: module.designator, pin: number, net: pin.net,
              message: 'The absolute input limit is known, but this net has neither a declared rail nor a modelled driver.' });
            interfaceChecks.push(record);
            continue;
          }
          record.voltage = voltage;
          checkedInterfacePins++;
          record.margin = Number((voltage - limit).toFixed(9));
          if (direct) record.driver = { component: direct.component.designator, pin: direct.pin.number, rail: direct.rail };
          if (voltage > limit) {
            record.verdict = 'EXCEEDS';
            findings.push({
              rule: 'DRIVER_ABS_MAX', severity: 'error', method: record.method,
              component: module.designator, pin: number, pinName: name, net: pin.net,
              voltage, limit, margin: record.margin, driver: record.driver,
              message: `${pin.net} sits at ${voltage} V on ${module.designator}.${name}; ${profile.manufacturerPart || profile.deviceName} allows at most ${limit} V of input voltage in absolute terms.`,
              qualification: 'Absolute input limits are judged only against declared rails and modelled driver rails on the exported netlist; AC coupling, bias networks and the internal input structure are not simulated.',
              evidence: profile.evidence,
            });
          } else {
            record.verdict = 'WITHIN';
          }
          interfaceChecks.push(record);
        }
      }
    }
    if (checkVihMin && !checkedInputHighPins) {
      unverified.push({ code: 'NO_SUPPORTED_INPUT_HIGH',
        message: 'No modelled interface input pin with a minimum high level was evaluated; this is not a passing review.' });
    }
  }

  // 方向脚被硬接到某一侧电源/地时，器件只会往一个方向搬数据。判断“反了”需要知道数据
  // 本来该往哪流：本规则只认“同一条网络上已有按 profile 建模的输出脚”这一条证据，两侧
  // 都没有建模驱动器时不下结论（报 UNVERIFIED_DIRECTION_PINS），不靠猜。
  let checkedDirectionStraps = 0;
  let evaluatedDirectionStraps = 0;
  if (enabled.has('TRANSLATOR_DIRECTION_STRAPPED')) {
    for (const component of reviewed) {
      const profile = profileFor(component);
      if (!profile?.directionPin) continue;
      const dirPin = component.pins.find(candidate => candidate.number === profile.directionPin);
      if (!dirPin || dirPin.name !== profile.directionPinName) {
        unverified.push({ code: 'PIN_PROFILE_MISMATCH', component: component.designator, pin: profile.directionPin,
          message: `Profile expects pin ${profile.directionPin} to be ${profile.directionPinName}.` });
        continue;
      }
      if (!dirPin.net) continue;
      const voltage = rails[dirPin.net];
      if (!Number.isFinite(voltage)) continue;
      checkedDirectionStraps++;
      const levelIsHigh = voltage > 0;
      const highIsAToB = profile.directionTruthTable?.high === 'A_TO_B';
      const inputSide = highIsAToB === levelIsHigh ? 'A' : 'B';
      const sides = profile.directionSides || {};
      const drivenSides = [];
      for (const side of ['A', 'B']) {
        const pin = component.pins.find(candidate => candidate.number === sides[side]);
        if (!pin?.net) continue;
        const peers = (connections.get(pin.net) || []).filter(peer => peer.pin !== pin);
        if (peers.some(peer => profileFor(peer.component)?.outputPins?.[peer.pin.number])) drivenSides.push(side);
      }
      if (!drivenSides.length) continue;
      evaluatedDirectionStraps++;
      if (drivenSides.includes(inputSide)) continue;
      findings.push({
        rule: 'TRANSLATOR_DIRECTION_STRAPPED', severity: 'error',
        component: component.designator, pin: profile.directionPin, pinName: dirPin.name, net: dirPin.net, voltage,
        direction: { strap: levelIsHigh ? 'high' : 'low', selectedInputSide: inputSide,
          selectedOutputSide: inputSide === 'A' ? 'B' : 'A', drivenSides },
        message: `${component.designator}.${dirPin.name} is tied to ${dirPin.net} (${voltage} V), so ${profile.manufacturerPart || profile.deviceName} only carries data ${inputSide === 'A' ? 'A to B' : 'B to A'}; the ${drivenSides.join('/')} side already has a modelled driver on the same net, so this output fights that driver.`,
        qualification: 'Judges only a direction strap tied directly to a declared rail, and only when the opposite data side has a pin with a curated output profile on the same net. Dynamic direction changes, tri-state buses and unmodelled drivers are not modelled.',
        evidence: profile.directionEvidence || profile.evidence,
      });
    }
    if (!checkedDirectionStraps) {
      unverified.push({ code: 'NO_SUPPORTED_DIRECTION_PINS',
        message: 'No profiled direction pin was tied to a declared rail; this is not a passing review.' });
    } else if (!evaluatedDirectionStraps) {
      unverified.push({ code: 'UNVERIFIED_DIRECTION_PINS',
        message: 'A direction strap was tied to a rail, but neither data side had a modelled driver, so the intended direction could not be established.' });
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
      componentsWithoutPins: reviewed.filter(component => !component.pins.length).map(component => component.designator),
      modelledComponents: reviewed.filter(component => profileFor(component)).map(component => component.designator),
      checkedPullups, checkedEnablePins, checkedEnableStraps, checkedGatePins, checkedPmosGates,
      checkedI2cTargets, checkedI2cBusLines, checkedInterfacePins, checkedInputHighPins, checkedDirectionStraps,
      checkedDelayCaps, checkedSupplyPins,
      interfaceChecks,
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
