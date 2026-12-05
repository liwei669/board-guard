// 原生导出是连接事实的唯一来源。所有查询限制在已加载工程，不接受文件路径或代码。
import { readFileSync } from 'node:fs';
import { normalizeNetlist, netlistFingerprint } from './audit.mjs';
import { classifyComponent, parseResistorOhms } from './families.mjs';

export const CURATED_PROFILES = JSON.parse(readFileSync(process.env.BOARDGUARD_PROFILES || new URL('../profiles/parts.json', import.meta.url), 'utf8')).parts;

export function resolvePartProfile(component, profiles = CURATED_PROFILES) {
  return profiles.find(profile => profile.deviceName
    ? profile.deviceName === component.props.DeviceName && (!profile.supplierPart || profile.supplierPart === component.supplierPart)
    : profile.manufacturerPart && (profile.manufacturerPart === component.manufacturerPart
      || (profile.manufacturerPartAliases || []).includes(component.manufacturerPart))
      && (!profile.supplierPart || profile.supplierPart === component.supplierPart)) || null;
}

export class CircuitGraph {
  constructor(input, profiles = CURATED_PROFILES) {
    this.native = typeof input === 'string' ? JSON.parse(input.replace(/^\uFEFF/, '')) : structuredClone(input);
    this.netlist = normalizeNetlist(this.native);
    if (this.netlist.components.length > 20000 || this.netlist.components.reduce((n, c) => n + c.pins.length, 0) > 200000) throw new Error('工程超过本次连接图的资源上限');
    this.fingerprint = netlistFingerprint(this.native);
    this.profiles = structuredClone(profiles);
    this.components = new Map(this.netlist.components.map(component => [component.designator, component]));
    this.nets = new Map();
    for (const component of this.components.values()) for (const pin of component.pins) if (pin.net) {
      if (!this.nets.has(pin.net)) this.nets.set(pin.net, []);
      this.nets.get(pin.net).push({ component: component.designator, pin: pin.number, name: pin.name, net: pin.net });
    }
  }

  part(ref) {
    const part = this.components.get(ref);
    if (!part) throw new Error(`工程中没有器件：${String(ref).slice(0, 100)}`);
    return part;
  }

  pin(ref, number) {
    const pin = this.part(ref).pins.find(pin => pin.number === String(number));
    if (!pin) throw new Error(`工程中没有引脚：${ref}.${number}`);
    return pin;
  }

  profile(ref) { return resolvePartProfile(this.part(ref), this.profiles); }

  inventory() {
    return {
      fingerprint: this.fingerprint, components: this.components.size, nets: this.nets.size,
      parts: [...this.components.values()].map(part => ({ ref: part.designator,
        manufacturerPart: part.manufacturerPart, deviceName: part.props.DeviceName || '', value: part.props.Value || '',
        family: classifyComponent(part).family, pins: part.pins.length, profiled: !!this.profile(part.designator) })),
      netNames: [...this.nets.keys()].sort(),
    };
  }

  inspect(ref) {
    const part = this.part(ref);
    return { ref, manufacturerPart: part.manufacturerPart, supplierPart: part.supplierPart,
      deviceName: part.props.DeviceName || '', value: part.props.Value || '', footprint: part.props.FootprintName || '',
      family: classifyComponent(part).family, pins: structuredClone(part.pins), profile: this.evidence(ref) };
  }

  connections(net, { offset = 0, limit = 100 } = {}) {
    if (!this.nets.has(net)) throw new Error(`工程中没有网络：${String(net).slice(0, 100)}`);
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('分页参数无效');
    const members = this.nets.get(net);
    return { net, total: members.length, endpoints: structuredClone(members.slice(offset, offset + limit)),
      nextOffset: offset + limit < members.length ? offset + limit : null };
  }

  evidence(ref) {
    const profile = this.profile(ref);
    if (!profile) return { available: false, reason: '没有已核实电气 profile；器件族和网络名称不能代替器件参数。' };
    return { available: true, profile: structuredClone(profile),
      limitation: 'profile 是人工核实的参数，不代表板上器件的实时状态；GPIO 输出能力不等于正在输出。' };
  }

  trace(ref, number, { maxDepth = 3, maxNodes = 80 } = {}) {
    if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 6 || !Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 200) throw new Error('追踪预算无效');
    const pin = this.pin(ref, number);
    if (!pin.net) return { origin: `${ref}.${number}`, nodes: [], paths: [], unconnected: true, truncated: false };
    const queue = [{ net: pin.net, path: [], depth: 0 }];
    const seen = new Set(); const nodes = []; const paths = [];
    while (queue.length && seen.size < maxNodes) {
      const item = queue.shift();
      if (seen.has(item.net)) continue;
      seen.add(item.net);
      nodes.push({ net: item.net, endpoints: structuredClone(this.nets.get(item.net) || []) });
      paths.push({ net: item.net, through: item.path });
      if (item.depth === maxDepth) continue;
      for (const endpoint of this.nets.get(item.net) || []) {
        const part = this.part(endpoint.component);
        if (part.pins.length !== 2 || classifyComponent(part).family !== 'resistor') continue;
        const ohms = parseResistorOhms(part.props.Value);
        if (!Number.isFinite(ohms)) continue;
        const other = part.pins.find(p => p.number !== endpoint.pin);
        if (!other?.net || seen.has(other.net)) continue;
        queue.push({ net: other.net, depth: item.depth + 1,
          path: [...item.path, { component: part.designator, fromPin: endpoint.pin, toPin: other.number, ohms }] });
      }
    }
    return { origin: `${ref}.${number}`, nodes, paths, truncated: queue.length > 0,
      limitation: '跨电阻追踪表示拓扑路径，不表示短路或实际节点电压；不穿过 IC、二极管或晶体管。' };
  }
}

export function suggestConfig(graph, supplied = {}) {
  const rules = new Set();
  for (const part of graph.components.values()) {
    const p = graph.profile(part.designator);
    if (!p) continue;
    if (p.kind === 'digital-module' && p.inputPins && Number.isFinite(p.inputHighMaxAboveSupply)) rules.add('PULLUP_OVERVOLTAGE');
    if (p.notFloatingPins) {
      for (const rule of ['ENABLE_FLOATING', 'ENABLE_HELD_LOW']) rules.add(rule);
      const hasCap = Object.keys(p.notFloatingPins).some(number => {
        const pin = part.pins.find(pin => pin.number === number);
        return pin?.net && (graph.nets.get(pin.net) || []).some(peer => classifyComponent(graph.part(peer.component)).family === 'capacitor');
      });
      if (hasCap) rules.add('ENABLE_DELAY_CAP_MISWIRED');
    }
    if (p.enablePins) rules.add('TRANSCEIVER_ENABLE_STRAPPED');
    if (p.directionPin) rules.add('TRANSLATOR_DIRECTION_STRAPPED');
    if (p.kind === 'mosfet') rules.add('GATE_DEFAULT_ON');
    if (p.kind === 'i2c-target') for (const rule of ['I2C_ADDRESS_CONFLICT', 'I2C_PULLUP_MISSING']) rules.add(rule);
    if (Number.isFinite(p.inputAbsMaxAboveSupply) || Number.isFinite(p.inputAbsMaxVolts)) rules.add('DRIVER_ABS_MAX');
    if (Number.isFinite(p.inputHighMin) || Number.isFinite(p.inputHighMinSupplyRatio)) rules.add('DRIVER_VIH_MIN');
    if (p.supplyPins && supplied.powerModes) rules.add('POWER_RAIL_UNREACHABLE');
  }
  const rails = supplied.rails || {};
  const missingSupplies = [];
  for (const part of graph.components.values()) {
    const p = graph.profile(part.designator);
    const pins = p?.supplyPins ? Object.keys(p.supplyPins) : p?.supplyPin ? [p.supplyPin] : [];
    for (const number of pins) {
      const pin = part.pins.find(pin => pin.number === number);
      if (pin?.net && !Number.isFinite(rails[pin.net])) missingSupplies.push({ component: part.designator, pin: number, net: pin.net });
    }
  }
  return { config: { ...structuredClone(supplied), rails: { ...rails }, rules: supplied.rules || [...rules] },
    missingSupplies, voltageHints: [...graph.nets.keys()].filter(net => /(?:\d+[vV]\d*|\d+(?:\.\d+)?V)/.test(net) && !Number.isFinite(rails[net]))
      .map(net => ({ net, accepted: false, reason: '网名仅是线索，不能据此声明真实电压。' })),
    provenance: { rails: Object.keys(rails).map(net => ({ net, source: 'caller-declaration' })), rules: supplied.rules ? 'caller-declaration' : 'profile-applicability' } };
}
