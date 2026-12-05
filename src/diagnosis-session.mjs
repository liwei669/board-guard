// 证据工作台：模型选择调查路径，程序核实事实。没有任意代码执行或文件读取入口。
import { createHash } from 'node:crypto';
import { auditNetlist } from './audit.mjs';
import { CircuitGraph, suggestConfig } from './circuit-graph.mjs';
import { classifyComponent, parseResistorOhms } from './families.mjs';
import { assessReview, uncertaintyKey } from './review-result.mjs';
import { validateDiagnosisConfig } from './diagnosis-config.mjs';

const finite = Number.isFinite;
const round = value => Number(value.toPrecision(12));
const idFor = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

export class DiagnosisSession {
  constructor(input, { config = {}, profiles, nativeReview = null } = {}) {
    this.graph = new CircuitGraph(input, profiles);
    validateDiagnosisConfig(config, this.graph);
    this.draft = suggestConfig(this.graph, config);
    this.config = this.draft.config;
    this.scope = this.config.reviewScope ? new Set(this.config.reviewScope.components) : null;
    this.audit = this.config.rules.length ? auditNetlist(input, this.config, this.graph.profiles)
      : { status: 'REVIEW_REQUIRED', findings: [], proposals: [], unverified: [{ code: 'NO_APPLICABLE_PROFILES',
        message: '没有可用于本工程的已核实规则；未覆盖不等于通过。' }], coverage: {} };
    this.nativeReview = nativeReview;
    this.proofs = new Map();
    this.toolCalls = [];
  }

  voltage(net, target) {
    const rails = this.config.rails;
    if (finite(rails[net])) return { value: rails[net], method: 'declared-rail', rail: net,
      assumptions: ['采用调用方声明的工作电压；不是实物测量。'] };
    const peers = (this.graph.nets.get(net) || []).filter(p => `${p.component}.${p.pin}` !== target);
    const branches = [];
    for (const peer of peers) {
      const part = this.graph.part(peer.component);
      const family = classifyComponent(part).family;
      if (family === 'capacitor' || family === 'testpoint') continue;
      if (family !== 'resistor' || part.pins.length !== 2) return { value: null,
        reason: `${peer.component}.${peer.pin} 的工作状态或负载未建模` };
      const other = part.pins.find(pin => pin.number !== peer.pin);
      const ohms = parseResistorOhms(part.props.Value);
      if (!other?.net || !finite(rails[other.net]) || !finite(ohms) || ohms < 0) return { value: null, reason: '电阻另一端电压或阻值未核实' };
      branches.push({ component: part.designator, pin: peer.pin, rail: other.net, voltage: rails[other.net], ohms });
    }
    if (!branches.length) return { value: null, reason: '没有已声明轨或可证明的无源驱动路径' };
    const shorts = branches.filter(b => b.ohms === 0);
    if (shorts.length && new Set(shorts.map(b => b.voltage)).size > 1) return { value: null, reason: '零欧路径连接不同声明电压，不能假定节点电压' };
    const conductance = branches.reduce((n, b) => n + (b.ohms ? 1 / b.ohms : 0), 0);
    const value = shorts.length ? shorts[0].voltage : branches.reduce((n, b) => n + b.voltage / b.ohms, 0) / conductance;
    return { value: round(value), method: 'resistive-dc', branches,
      assumptions: ['输入为高阻、稳态且无内部钳位电流；不证明瞬态或实际引脚电压。'] };
  }

  verify(request) {
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('核验参数必须是对象');
    const allowed = new Set(['kind', 'component', 'pin', 'contract']);
    if (Object.keys(request).some(key => !allowed.has(key))) throw new Error('核验参数包含不支持的字段；模型不能提供阈值或代码');
    const { kind, component, pin, contract } = request;
    const proof = { id: `E-${idFor([this.graph.fingerprint, this.config, request])}`, kind, component: component || null,
      pin: pin == null ? null : String(pin), verdict: 'UNRESOLVED', observations: [], evidence: [], assumptions: [], message: '' };
    const graph = this.graph;
    const rails = this.config.rails;
    const target = kind === 'connection' ? (this.config.connectionContracts || []).find(item => item.id === contract)?.from?.component : component;
    if (this.scope && target && !this.scope.has(target)) {
      proof.verdict = 'NOT_APPLICABLE'; proof.message = '该对象在结论范围之外；仍保留在完整拓扑中。'; return this.remember(proof);
    }
    if (kind === 'connection') {
      const item = (this.config.connectionContracts || []).find(item => item.id === contract);
      if (!item || typeof item.source !== 'string' || !item.source.trim()) throw new Error('连接核验必须引用调用方提供、有来源的接口契约 ID');
      if (!['same-net', 'different-net'].includes(item.relation)) throw new Error('接口契约关系必须为 same-net 或 different-net');
      const a = graph.pin(item.from.component, item.from.pin);
      const b = item.to ? graph.pin(item.to.component, item.to.pin) : null;
      const targetNet = b ? b.net : item.net;
      if (typeof targetNet !== 'string') throw new Error('接口契约缺少目标网络或引脚');
      proof.component = item.from.component; proof.pin = String(item.from.pin);
      proof.observations = [{ endpoint: `${proof.component}.${proof.pin}`, net: a.net },
        { endpoint: item.to ? `${item.to.component}.${item.to.pin}` : null, net: targetNet }];
      proof.evidence = [{ type: 'declared-interface-contract', id: item.id, source: item.source, relation: item.relation }];
      proof.assumptions = ['连接要求来自调用方接口契约；只证明原生网表的网络归属，不证明实物导通。'];
      const same = Boolean(a.net && targetNet && a.net === targetNet);
      proof.verdict = (item.relation === 'same-net' ? same : !same && !!a.net && !!targetNet) ? 'SATISFIED' : 'VIOLATED';
      if (item.relation === 'different-net' && (!a.net || !targetNet)) proof.verdict = 'UNRESOLVED';
      proof.message = `${proof.component}.${proof.pin} 的实际连接${proof.verdict === 'VIOLATED' ? '违反' : proof.verdict === 'SATISFIED' ? '满足' : '尚不能核实'}接口契约 ${item.id}`;
    } else {
      if (!['supply', 'input-limit', 'pin-profile', 'gate-bias'].includes(kind)) throw new Error(`不支持的核验种类：${kind}`);
      const part = graph.part(component);
      const profile = graph.profile(component);
      if (!profile) {
        proof.message = '没有已核实器件参数；需要匹配厂家、型号、封装和符号。';
        return this.remember(proof);
      }
      proof.evidence = [profile.evidence].filter(Boolean);
      if (kind === 'pin-profile') {
        const expected = new Map(); const conflicts = [];
        const add = (n, name) => { if (expected.has(n) && expected.get(n) !== name) conflicts.push({ pin: n, names: [expected.get(n), name] }); expected.set(n, name); };
        for (const field of ['inputPins', 'outputPins', 'notFloatingPins']) for (const [n, name] of Object.entries(profile[field] || {})) add(n, name);
        for (const [n, spec] of Object.entries(profile.supplyPins || {})) add(n, spec.name);
        if (profile.supplyPin) add(profile.supplyPin, profile.supplyPinName);
        const mismatches = [...expected].filter(([n, name]) => part.pins.find(p => p.number === n)?.name !== name)
          .map(([n, name]) => ({ pin: n, expectedName: name, actualName: part.pins.find(p => p.number === n)?.name ?? null }));
        proof.observations = [...conflicts, ...mismatches];
        proof.verdict = conflicts.length || mismatches.length ? 'UNRESOLVED' : 'SATISFIED';
        proof.message = conflicts.length || mismatches.length ? '符号与 profile 映射未核实；不能把参数套在这些脚上。' : '已声明参数的符号引脚名称一致。';
        if (!expected.size && !conflicts.length) { proof.verdict = 'NOT_APPLICABLE'; proof.message = '该 profile 没有本检查可用的引脚映射，不累计为映射已核实。'; }
      } else if (kind === 'supply') {
        const p = graph.pin(component, pin);
        const name = profile.supplyPins?.[String(pin)]?.name || (String(pin) === profile.supplyPin ? profile.supplyPinName : null);
        if (!name) proof.verdict = 'NOT_APPLICABLE';
        else if (p.name !== name) proof.message = '供电脚名称与 profile 不符，先核实映射。';
        else if (!finite(rails[p.net])) proof.message = `供电网络 ${p.net || '(空)'} 缺少工作电压声明。`;
        else if (!finite(profile.supplyMin) || !finite(profile.supplyMax)) proof.message = '缺少已核实的推荐供电范围。';
        else if (rails[p.net] === 0) proof.message = '电源声明为 0 V；需要确认该工况是否要求器件工作，不能把有意断电直接算作缺陷。';
        else {
          proof.observations = [{ endpoint: `${component}.${pin}`, net: p.net, voltage: rails[p.net] }];
          proof.computation = { value: rails[p.net], minimum: profile.supplyMin, maximum: profile.supplyMax, unit: 'V' };
          proof.verdict = rails[p.net] < profile.supplyMin || rails[p.net] > profile.supplyMax ? 'VIOLATED' : 'SATISFIED';
          proof.assumptions = ['采用声明的正常工作电压；推荐工作范围不是绝对最大额定值，不评价未声明的有意断电模式。'];
          proof.message = `${component}.${pin} ${proof.verdict === 'VIOLATED' ? '超出' : '处于'}已核实推荐供电范围。`;
        }
      } else if (kind === 'input-limit') {
        const p = graph.pin(component, pin);
        if (!profile.inputPins?.[String(pin)]) proof.verdict = 'NOT_APPLICABLE';
        else if (profile.inputPins[String(pin)] !== p.name) proof.message = '输入引脚映射不符。';
        else {
          const supply = part.pins.find(p => p.number === profile.supplyPin);
          const supplyMapped = supply && supply.name === profile.supplyPinName;
          const vdd = profile.supplyNet && !profile.supplyPin ? rails[profile.supplyNet] : supplyMapped ? rails[supply.net] : undefined;
          let limit = null; let basis = null;
          if (finite(profile.inputAbsMaxVolts)) { limit = profile.inputAbsMaxVolts; basis = 'absolute-input-limit'; }
          else if (finite(vdd) && finite(profile.inputAbsMaxAboveSupply)) { limit = vdd + profile.inputAbsMaxAboveSupply; basis = 'absolute-input-limit'; }
          else if (finite(vdd) && finite(profile.inputHighMaxAboveSupply)) { limit = vdd + profile.inputHighMaxAboveSupply; basis = 'specified-input-high-range'; }
          const voltage = this.voltage(p.net, `${component}.${pin}`);
          proof.observations = [{ endpoint: `${component}.${pin}`, net: p.net, ...voltage }];
          proof.assumptions = voltage.assumptions || [];
          if (![profile.inputAbsMaxVolts, profile.inputAbsMaxAboveSupply, profile.inputHighMaxAboveSupply].some(finite)) {
            proof.verdict = 'NOT_APPLICABLE'; proof.message = '该 profile 未提供本检查使用的输入上限；VIH 下限由对应规则单独评估。';
          } else if (!finite(limit) || !finite(voltage.value)) proof.message = voltage.reason || '缺少已核实供电引脚、工作电压或输入上限。';
          else if (basis !== 'absolute-input-limit' && (vdd < profile.supplyMin || vdd > profile.supplyMax)) proof.message = '供电不在已核实工作范围，不能外推输入范围公式。';
          else {
            proof.computation = { value: voltage.value, maximum: round(limit), margin: round(limit - voltage.value), unit: 'V', basis };
            proof.verdict = voltage.value > limit ? 'VIOLATED' : 'SATISFIED';
            proof.message = `${component}.${pin} 的${voltage.method === 'declared-rail' ? '声明轨' : '无钳位稳态'}电压${proof.verdict === 'VIOLATED' ? '超出' : '未超过'}${basis === 'absolute-input-limit' ? '绝对输入上限' : '规定输入高电平范围'}。`;
          }
        }
      } else if (kind === 'gate-bias') {
        if (profile.kind !== 'mosfet') proof.verdict = 'NOT_APPLICABLE';
        else {
          const gate = part.pins.find(p => p.number === profile.gatePin || (!profile.gatePin && p.name === profile.gatePinName));
          const source = part.pins.find(p => p.number === profile.sourcePin || (!profile.sourcePin && p.name === profile.sourcePinName));
          if (!gate || !source || gate.name !== profile.gatePinName || source.name !== profile.sourcePinName || !finite(rails[source.net])) proof.message = '栅源映射或源极电位未核实。';
          else {
            const voltage = this.voltage(gate.net, `${component}.${gate.number}`);
            proof.pin = gate.number;
            if (!finite(voltage.value)) proof.message = voltage.reason;
            else {
              const vgs = voltage.value - rails[source.net];
              proof.observations = [{ gateNet: gate.net, sourceNet: source.net, gateVoltage: voltage.value, sourceVoltage: rails[source.net] }];
              const channel = String(profile.channel || 'N').toUpperCase();
              proof.computation = { vgs: round(vgs), thresholdMaximum: profile.gateThresholdMax, channel, unit: 'V' };
              const conducting = (channel === 'P' ? -vgs : vgs) > profile.gateThresholdMax;
              const requiredOff = this.config.defaultStates?.[component] === 'off';
              proof.verdict = requiredOff ? conducting ? 'VIOLATED' : 'UNRESOLVED' : 'UNRESOLVED';
              proof.assumptions = [...(voltage.assumptions || []), 'VGS(th) 仅表示小电流阈值，不保证负载电流或低导通电阻。'];
              proof.message = conducting ? requiredOff ? '栅源偏置与声明的默认关断要求冲突。' : '偏置可能导通；没有默认态要求，不能认定设计错误。'
                : '未证明默认导通；缺少完整阈值范围、驱动及瞬态条件，不能据此证明可靠关断。';
            }
          }
        }
      }
    }
    return this.remember(proof);
  }

  remember(proof) { this.proofs.set(proof.id, structuredClone(proof)); return proof; }

  sweep() {
    for (const part of this.graph.components.values()) {
      if (this.scope && !this.scope.has(part.designator)) continue;
      const profile = this.graph.profile(part.designator);
      if (!profile) continue;
      this.verify({ kind: 'pin-profile', component: part.designator });
      const supplies = profile.supplyPins ? Object.keys(profile.supplyPins) : profile.supplyPin ? [profile.supplyPin] : [];
      for (const pin of supplies) if (part.pins.some(p => p.number === pin)) this.verify({ kind: 'supply', component: part.designator, pin });
      for (const pin of Object.keys(profile.inputPins || {})) if (part.pins.some(p => p.number === pin && p.net))
        this.verify({ kind: 'input-limit', component: part.designator, pin });
      if (this.config.defaultStates?.[part.designator]) this.verify({ kind: 'gate-bias', component: part.designator });
    }
    for (const contract of this.config.connectionContracts || []) this.verify({ kind: 'connection', contract: contract.id });
    return this.report();
  }

  call(name, args = {}) {
    validateToolArguments(name, args);
    let result;
    if (name === 'inventory') result = this.graph.inventory();
    else if (name === 'inspect_component') result = this.graph.inspect(args.component);
    else if (name === 'inspect_net') result = this.graph.connections(args.net, { offset: args.offset ?? 0, limit: args.limit ?? 100 });
    else if (name === 'trace_pin') result = this.graph.trace(args.component, args.pin, { maxDepth: args.maxDepth ?? 3 });
    else if (name === 'datasheet_evidence') result = this.graph.evidence(args.component);
    else if (name === 'verify_constraint') result = this.verify(args);
    else if (name === 'review_progress') result = this.report();
    else throw new Error(`没有此只读工具：${name}`);
    this.toolCalls.push({ index: this.toolCalls.length + 1, name, arguments: structuredClone(args), resultId: result?.id || null });
    return result;
  }

  report() {
    const checks = [...this.proofs.values()].map(p => structuredClone(p));
    const findings = checks.filter(p => p.verdict === 'VIOLATED');
    const gaps = checks.filter(p => p.verdict === 'UNRESOLVED');
    const unprofiled = this.graph.inventory().parts.filter(p => (!this.scope || this.scope.has(p.ref)) && !p.profiled && ['ic', 'transistor', 'unknown'].includes(p.family));
    const unusedProfiles = this.graph.inventory().parts.filter(p => (!this.scope || this.scope.has(p.ref)) && p.profiled && ['ic', 'transistor', 'unknown'].includes(p.family)
      && !checks.some(c => c.component === p.ref && c.kind !== 'pin-profile' && c.verdict !== 'NOT_APPLICABLE'));
    const unknown = [...this.audit.unverified, ...gaps.map(p => ({ code: 'CONSTRAINT_UNRESOLVED', component: p.component,
      pin: p.pin, field: p.kind, message: p.message })), ...unprofiled.map(p => ({ code: 'UNPROFILED_COMPONENT', component: p.ref,
      message: '只有器件族，未应用电气参数；需要核实型号、符号和手册。' })), ...unusedProfiles.map(p => ({ code: 'PROFILE_NOT_EVALUATED', component: p.ref,
      message: '已匹配参数资料，但本次没有适用的电气约束核验；资料存在不代表完成检查。' }))];
    const unverified = [...new Map(unknown.map(item => [uncertaintyKey(item), item])).values()];
    const nativeVerdict = this.nativeReview ? assessReview(this.nativeReview) : null;
    const hasIssue = findings.length || this.audit.findings.length || nativeVerdict?.status === 'ISSUES_FOUND';
    const status = hasIssue ? 'ISSUES_FOUND' : unverified.length || nativeVerdict?.status === 'REVIEW_REQUIRED' || !nativeVerdict
      ? 'REVIEW_REQUIRED' : 'SUPPORTED_RULE_PASSED';
    return { schemaVersion: 1, status, exitCode: status === 'ISSUES_FOUND' ? 2 : status === 'REVIEW_REQUIRED' ? 3 : 0,
      fingerprint: this.graph.fingerprint, findings, ruleFindings: structuredClone(this.audit.findings), unverified,
      checks, configDraft: structuredClone(this.draft), nativeVerdict,
      native: this.nativeReview ? { schematicDrc: this.nativeReview.eda?.drcViolations ?? null,
        pcbDrc: this.nativeReview.eda?.pcbDrcViolations ?? null,
        pcbViolations: (this.nativeReview.eda?.pcbs || []).flatMap(p => (p.drc?.violations || []).map(v => ({ pcb: p.name, ...structuredClone(v) }))),
        connectivity: structuredClone(this.nativeReview.pcb?.findings || []) } : null,
      coverage: { components: this.graph.components.size, nets: this.graph.nets.size,
        profiled: this.graph.inventory().parts.filter(p => p.profiled).length, unprofiledElectrical: unprofiled,
        checks: { satisfied: checks.filter(p => p.verdict === 'SATISFIED').length, violated: findings.length,
          unresolved: gaps.length, notApplicable: checks.filter(p => p.verdict === 'NOT_APPLICABLE').length } },
      toolCalls: structuredClone(this.toolCalls),
      limitation: '只核验已加载原生连接和有来源的参数/接口契约；未覆盖项不外推。不是实物导通、热、EMC 或整板安全认证。' };
  }
}

export const DIAGNOSIS_TOOLS = [
  { name: 'inventory', description: '读取完整工程器件和网络清单。', properties: {} },
  { name: 'inspect_component', description: '查器件所有原生引脚、连接和已核实 profile。', properties: { component: { type: 'string' } }, required: ['component'] },
  { name: 'inspect_net', description: '查网络的全部参与者，必须继续翻页直到 nextOffset 为空。', properties: { net: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 200 } }, required: ['net'] },
  { name: 'trace_pin', description: '跨电阻追踪引脚路径，不推断电压或物理短路。', properties: { component: { type: 'string' }, pin: { type: 'string' }, maxDepth: { type: 'integer', minimum: 0, maximum: 6 } }, required: ['component', 'pin'] },
  { name: 'datasheet_evidence', description: '取人工核实的手册参数与文档/页表；没有 profile 时如实返回缺口。', properties: { component: { type: 'string' } }, required: ['component'] },
  { name: 'verify_constraint', description: '程序核验候选问题，阈值只能来自 profile，连接要求只能引用已有接口契约。', properties: {
    kind: { type: 'string', enum: ['supply', 'input-limit', 'pin-profile', 'gate-bias', 'connection'] }, component: { type: 'string' }, pin: { type: 'string' }, contract: { type: 'string' } }, required: ['kind'] },
  { name: 'review_progress', description: '读取当前核验证据、规则风险和覆盖缺口。', properties: {} },
].map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description,
  parameters: { type: 'object', properties: tool.properties, required: tool.required || [], additionalProperties: false } } }));

export function validateToolArguments(name, args) {
  const definition = DIAGNOSIS_TOOLS.find(t => t.function.name === name)?.function.parameters;
  if (!definition) throw new Error(`没有此只读工具：${name}`);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('工具参数必须是对象');
  for (const key of Object.keys(args)) if (!Object.hasOwn(definition.properties, key)) throw new Error(`不支持的参数：${key}`);
  for (const key of definition.required) if (!Object.hasOwn(args, key)) throw new Error(`缺少参数：${key}`);
  for (const [key, value] of Object.entries(args)) {
    const spec = definition.properties[key];
    if (spec.type === 'string' && (typeof value !== 'string' || value.length > 500)) throw new Error(`字符串参数无效：${key}`);
    if (spec.type === 'integer' && (!Number.isInteger(value) || value < spec.minimum || value > (spec.maximum ?? Infinity))) throw new Error(`整数参数无效：${key}`);
    if (spec.enum && !spec.enum.includes(value)) throw new Error(`枚举参数无效：${key}`);
  }
}
