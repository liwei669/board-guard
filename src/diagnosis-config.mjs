// 调查配置只接受明确声明；网名不能充当电压或接口意图证据。
import { SUPPORTED_RULES } from './audit.mjs';
const object = value => value && typeof value === 'object' && !Array.isArray(value);
export function validateDiagnosisConfig(config, graph) {
  if (!object(config)) throw new Error('诊断配置必须为对象');
  if (config.rails !== undefined && !object(config.rails)) throw new Error('rails 必须为网络到电压的对象');
  for (const [net, value] of Object.entries(config.rails || {})) {
    if (!net.trim() || !Number.isFinite(value) || value < 0) throw new Error('声明轨电压必须为非负有限数字；负电源域尚未建模');
  }
  if (config.rules !== undefined && (!Array.isArray(config.rules) || config.rules.some(rule => !SUPPORTED_RULES.includes(rule)))) throw new Error('rules 包含不支持的规则');
  if (config.reviewScope !== undefined) {
    const refs = config.reviewScope?.components;
    if (!Array.isArray(refs) || !refs.length || new Set(refs).size !== refs.length) throw new Error('reviewScope.components 必须为非空、无重复的器件列表');
    for (const ref of refs) graph.part(ref);
  }
  if (config.defaultStates !== undefined && !object(config.defaultStates)) throw new Error('defaultStates 必须为对象');
  for (const [ref, state] of Object.entries(config.defaultStates || {})) {
    graph.part(ref); if (!['on', 'off'].includes(state)) throw new Error('默认态只支持 on/off');
  }
  if (config.connectionContracts !== undefined && (!Array.isArray(config.connectionContracts) || config.connectionContracts.length > 1000)) throw new Error('接口契约数组无效');
  const ids = new Set();
  for (const contract of config.connectionContracts || []) {
    if (!object(contract) || typeof contract.id !== 'string' || !contract.id.trim() || ids.has(contract.id)) throw new Error('接口契约 ID 无效或重复');
    ids.add(contract.id);
    if (typeof contract.source !== 'string' || !contract.source.trim()) throw new Error('接口契约必须有来源');
    if (!['same-net', 'different-net'].includes(contract.relation)) throw new Error('接口契约关系无效');
    graph.pin(contract.from?.component, contract.from?.pin);
    if (contract.to && contract.net !== undefined) throw new Error('接口契约只能指定一个目标');
    if (contract.to) graph.pin(contract.to.component, contract.to.pin);
    else if (typeof contract.net !== 'string' || !graph.nets.has(contract.net)) throw new Error('接口契约目标网络不在原生网表中');
  }
}
