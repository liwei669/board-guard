import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DiagnosisSession } from '../src/diagnosis-session.mjs';
import { diagnoseProject } from '../src/diagnose-project.mjs';
import { DiagnosisStore } from '../src/diagnosis-tools.mjs';
const root = fileURLToPath(new URL('..', import.meta.url));
const inputPath = join(root, 'docs/demo/before.netlist.json');
const input = JSON.parse(readFileSync(inputPath, 'utf8'));
const config = JSON.parse(readFileSync(join(root, 'configs/demo.config.json'), 'utf8'));

test('产品入口使用真实原生导出，保留来源摘要并输出可操作报告', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'boardguard-product-')); t.after(() => rmSync(folder, { recursive: true, force: true }));
  const before = readFileSync(inputPath);
  const { result, outputDir } = await diagnoseProject({ input: inputPath, config, outputDir: join(folder, 'run') });
  assert.equal(result.investigation.status, 'LOCAL_ONLY');
  assert.equal(result.exitCode, 2);
  assert.ok(result.report.findings.some(p => p.component === 'U1' && p.pin === '18'));
  assert.deepEqual(readFileSync(inputPath), before);
  assert.equal(result.source.originalUnchanged, true);
  assert.ok(existsSync(join(outputDir, 'diagnosis.md')));
  assert.match(readFileSync(join(outputDir, 'diagnosis.md'), 'utf8'), /不相加作为缺陷总数/);
});

test('CLI 无配置可运行，缺电压时弃权，不把网名当实测', t => {
  const folder = mkdtempSync(join(tmpdir(), 'boardguard-cli-')); t.after(() => rmSync(folder, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, ['scripts/diagnose.mjs', inputPath, '--out', join(folder, 'run')], { cwd: root, encoding: 'utf8', windowsHide: true });
  // 这个最小演示本身还存在显式 EN 空网络；无电压声明只阻止电压结论，不掩盖连接事实。
  assert.equal(result.status, 2, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.mode, 'LOCAL_ONLY'); assert.ok(data.unverified > 0);
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'run/config-draft.json'), 'utf8')).config.rails, {});
  const report = JSON.parse(readFileSync(join(folder, 'run/diagnosis.json'), 'utf8')).report;
  assert.equal(report.findings.filter(p => ['supply', 'input-limit'].includes(p.kind)).length, 0);
});

test('配置中的错误类型、伪造目标网络和无来源契约会在判断前拒绝', () => {
  assert.throws(() => new DiagnosisSession(input, { config: { rails: { GND: '0' } } }), /有限数字/);
  assert.throws(() => new DiagnosisSession(input, { config: { connectionContracts: [{ id: 'x', from: { component: 'R1', pin: '1' }, net: 'UNDECLARED', relation: 'different-net', source: 'spec' }] } }), /目标网络/);
  assert.throws(() => new DiagnosisSession(input, { config: { connectionContracts: [{ id: 'x', from: { component: 'R1', pin: '1' }, net: '5V', relation: 'same-net' }] } }), /来源/);
});

test('调查范围只限制结论，范围外器件仍可查询且不能成为确认问题', () => {
  const session = new DiagnosisSession(input, { config: { ...config, reviewScope: { components: ['R1'] } } });
  assert.ok(session.graph.inspect('U1').pins.length);
  assert.equal(session.verify({ kind: 'input-limit', component: 'U1', pin: '18' }).verdict, 'NOT_APPLICABLE');
  assert.equal(session.sweep().findings.length, 0);
});

test('宿主工作台会话隔离、查询预算、过期和关闭', async () => {
  let now = 100;
  const store = new DiagnosisStore({ now: () => now, ttlMs: 1000, maxQueries: 2, maxSessions: 1,
    run: async () => ({ session: new DiagnosisSession(input, { config }), result: { report: {} }, outputDir: 'local' }) });
  const opened = await store.start({ input: 'native-export' });
  await assert.rejects(store.start({ input: 'native-export' }), /上限/);
  assert.throws(() => store.query({ sessionId: 'other', tool: 'inventory' }), /不存在/);
  assert.equal(store.query({ sessionId: opened.sessionId, tool: 'inspect_component', arguments: { component: 'U1' } }).ref, 'U1');
  assert.throws(() => store.query({ sessionId: opened.sessionId, tool: 'inventory', arguments: { path: '../secret' } }), /不支持/);
  assert.throws(() => store.query({ sessionId: opened.sessionId, tool: 'inventory' }), /预算/);
  now = 2000; assert.throws(() => store.query({ sessionId: opened.sessionId, tool: 'inventory' }), /过期/);
  assert.equal(store.close({ sessionId: opened.sessionId }).closed, false);
});

test('CLI 拒绝未知开关，不会悄悄忽略拼错的权限或预算参数', () => {
  const result = spawnSync(process.execPath, ['scripts/diagnose.mjs', inputPath, '--apply'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 1); assert.match(result.stderr, /不支持的参数/);
});
