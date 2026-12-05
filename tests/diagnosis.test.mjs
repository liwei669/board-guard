import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CircuitGraph, suggestConfig } from '../src/circuit-graph.mjs';
import { DiagnosisSession } from '../src/diagnosis-session.mjs';
const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const input = read('../docs/demo/before.netlist.json');
const config = read('../configs/demo.config.json');

test('连接工作台只返回原生引脚，未知引用和路径不被当成文件读取', () => {
  const graph = new CircuitGraph(input);
  assert.equal(graph.pin('U1', '18').net, 'I2C_SDA');
  assert.throws(() => graph.inspect('../../.credentials'), /没有器件/);
  assert.throws(() => graph.connections('MISSING'), /没有网络/);
  assert.throws(() => graph.connections('I2C_SDA', { limit: 10000 }), /分页/);
});

test('电阻追网保留器件/引脚路径，不冒称短路', () => {
  const graph = new CircuitGraph(input);
  const trace = graph.trace('U1', '18');
  assert.ok(trace.paths.some(p => p.net === '5V' && p.through.some(step => step.component === 'R1')));
  assert.match(trace.limitation, /不表示短路/);
});

test('无配置可调查，但不能把 5V 网名当电压证据', () => {
  const session = new DiagnosisSession(input);
  const draft = suggestConfig(session.graph);
  assert.deepEqual(draft.config.rails, {});
  assert.ok(draft.voltageHints.some(hint => hint.net === '5V' && hint.accepted === false));
  assert.ok(session.sweep().unverified.length > 0);
});

test('模型可请求新的通用输入约束核验，不能提供假阈值', () => {
  const session = new DiagnosisSession(input, { config });
  const proof = session.verify({ kind: 'input-limit', component: 'U1', pin: '18' });
  assert.equal(proof.verdict, 'VIOLATED');
  assert.equal(proof.computation.value, 5);
  assert.equal(proof.computation.maximum, 3.6);
  assert.ok(proof.evidence[0].voltageTable);
  assert.throws(() => session.verify({ kind: 'input-limit', component: 'U1', pin: '18', limit: 99 }), /不支持/);
});

test('接口接错可由有来源的契约验证，不受现有电气规则种类限制', () => {
  const session = new DiagnosisSession(input, { config: { ...config, connectionContracts: [{ id: 'pullup-rail',
    from: { component: 'R1', pin: '1' }, to: { component: 'U1', pin: '3' }, relation: 'same-net', source: '独立接口要求：逻辑上拉使用模组同轨' }] } });
  const proof = session.verify({ kind: 'connection', contract: 'pullup-rail' });
  assert.equal(proof.verdict, 'VIOLATED');
  assert.equal(proof.observations[0].net, '5V');
  assert.throws(() => session.verify({ kind: 'connection', contract: 'made-up' }), /调用方/);
});

test('修复后的真实导出满足同一输入上限约束', () => {
  const after = read('../docs/demo/after.netlist.json');
  const session = new DiagnosisSession(after, { config });
  assert.equal(session.verify({ kind: 'input-limit', component: 'U1', pin: '18' }).verdict, 'SATISFIED');
});

test('归档手册查询不伪造未知器件的参数', () => {
  const changed = structuredClone(input);
  changed.components.gge1.props['Manufacturer Part'] = 'NEW-UNKNOWN-MCU';
  const session = new DiagnosisSession(changed, { config });
  assert.equal(session.call('datasheet_evidence', { component: 'U1' }).available, false);
  assert.equal(session.verify({ kind: 'input-limit', component: 'U1', pin: '18' }).verdict, 'UNRESOLVED');
});

test('证据 ID 绑定工程内容，模型修改返回对象不会篡改存档证据', () => {
  const session = new DiagnosisSession(input, { config });
  const proof = session.verify({ kind: 'input-limit', component: 'U1', pin: '18' });
  proof.verdict = 'SATISFIED';
  assert.equal(session.report().checks.find(p => p.id === proof.id).verdict, 'VIOLATED');
});

test('查询预算明确截断，不静默丢失大网络参与者', () => {
  const graph = new CircuitGraph(input);
  const first = graph.connections('I2C_SDA', { limit: 1 });
  assert.equal(first.total, 2);
  assert.equal(first.nextOffset, 1);
  assert.equal(graph.connections('I2C_SDA', { limit: 1, offset: 1 }).nextOffset, null);
});

test('工具工作台没有 shell、任意文件或写回工具', () => {
  const session = new DiagnosisSession(input, { config });
  for (const name of ['apply', 'exec', 'read_file', 'write_file']) assert.throws(() => session.call(name), /没有此只读工具/);
});

test('声明断电的器件需要工作模式证据，不能仅因 0 V 低于推荐范围就认定设计错误', () => {
  const session = new DiagnosisSession(input, { config: { ...config, rails: { ...config.rails, '3V3': 0 } } });
  const proof = session.verify({ kind: 'supply', component: 'U1', pin: '3' });
  assert.equal(proof.verdict, 'UNRESOLVED'); assert.match(proof.message, /有意断电/);
});

test('有 profile 而没有引脚映射，不累计为完成映射核验', () => {
  const session = new DiagnosisSession(input, { config });
  assert.equal(session.verify({ kind: 'pin-profile', component: 'R1' }).verdict, 'NOT_APPLICABLE');
});
