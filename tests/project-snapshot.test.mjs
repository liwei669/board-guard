import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, renameSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertDisjoint, ownOutput, directoryDigest, copyVerified, runTransaction, recoverPending, atomicJson, acquireRunLock } from '../src/project-snapshot.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'boardguard-txn-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source'); mkdirSync(source); writeFileSync(join(source, 'circuit.txt'), 'original');
  const workspace = ownOutput(source, join(root, 'run'));
  const projectDir = workspace.child('project');
  const digest = directoryDigest(source); copyVerified(source, projectDir, digest);
  return { root, source, workspace, projectDir, digest, snapshotDir: workspace.child('snapshots', 'step-1') };
}

test('Windows 暂时占用原子目标时有界重试，成功前不删除旧日志', t => {
  const f = fixture(t); const path = f.workspace.child('journal.json'); atomicJson(path, { old: true }); let attempts = 0;
  atomicJson(path, { next: true }, { wait: () => {}, rename: (a, b) => {
    if (++attempts < 3) { assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { old: true }); throw Object.assign(new Error('locked'), { code: 'EPERM' }); }
    renameSync(a, b);
  } });
  assert.equal(attempts, 3); assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { next: true });
});

test('持续占用不能伪装为落盘成功，也不会损坏旧日志或泄漏临时文件', t => {
  const f = fixture(t); const path = f.workspace.child('journal.json'); atomicJson(path, { old: true }); let attempts = 0;
  assert.throws(() => atomicJson(path, { next: true }, { wait: () => {}, rename: () => { attempts++; throw Object.assign(new Error('locked'), { code: 'EPERM' }); } }), /locked/);
  assert.equal(attempts, 8); assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { old: true });
  assert.ok(!readdirSync(f.workspace.root).some(n => n.endsWith('.tmp')));
});

test('输出重叠在创建目录前拒绝', t => {
  const f = fixture(t); const bad = join(f.source, 'out');
  assert.throws(() => assertDisjoint(f.source, bad), /重叠/);
  assert.equal(existsSync(bad), false);
  assert.throws(() => assertDisjoint(f.source, f.root), /重叠/);
});
test('未知所有权目录不会被清空', t => {
  const f = fixture(t); const foreign = join(f.root, 'foreign'); mkdirSync(foreign); writeFileSync(join(foreign, 'keep.txt'), 'keep');
  assert.throws(() => ownOutput(f.source, foreign), /所有权标记/);
  assert.equal(readFileSync(join(foreign, 'keep.txt'), 'utf8'), 'keep');
});
test('复制前源内容变化立即拒绝，不打开 EDA', t => {
  const f = fixture(t); writeFileSync(join(f.source, 'circuit.txt'), 'changed');
  assert.throws(() => copyVerified(f.source, join(f.root, 'new'), f.digest), /已变化/);
  assert.equal(existsSync(join(f.root, 'new')), false);
});
test('复检或解析异常恢复该步，源目录摘要不变', t => {
  const f = fixture(t);
  const result = runTransaction({ ...f, index: 1, write: () => writeFileSync(join(f.projectDir, 'circuit.txt'), 'mutated'),
    review: () => { throw new Error('netlist export failed'); }, validate: () => { throw new Error('不应调用'); } });
  assert.equal(result.accepted, false); assert.equal(result.restored, true);
  assert.equal(directoryDigest(f.projectDir), f.digest); assert.equal(directoryDigest(f.source), f.digest);
});
test('核验器抛异常也恢复，不能绕过事务', t => {
  const f = fixture(t);
  const result = runTransaction({ ...f, index: 1, write: () => writeFileSync(join(f.projectDir, 'circuit.txt'), 'mutated'),
    review: () => ({}), validate: () => { throw new Error('invalid report'); } });
  assert.equal(result.restored, true); assert.equal(directoryDigest(f.projectDir), f.digest);
});
test('闸门拒绝后副本逐字节恢复', t => {
  const f = fixture(t);
  const result = runTransaction({ ...f, index: 1, write: () => writeFileSync(join(f.projectDir, 'extra.txt'), 'unexpected'),
    review: () => ({}), validate: () => ({ passed: false, reasons: ['unexpected change'] }) });
  assert.equal(result.accepted, false); assert.equal(directoryDigest(f.projectDir), f.digest);
});
test('中断留下的 pending 日志在下一次运行恢复', t => {
  const f = fixture(t);
  copyVerified(f.projectDir, f.snapshotDir, f.digest);
  atomicJson(f.workspace.child('transaction.json'), { version: 1, state: 'pending', index: 1, snapshotDigest: f.digest });
  writeFileSync(join(f.projectDir, 'circuit.txt'), 'interrupted');
  assert.equal(recoverPending(f.workspace).restored, true);
  assert.equal(directoryDigest(f.projectDir), f.digest);
});
test('损坏恢复点不被冒充成已回滚', t => {
  const f = fixture(t);
  assert.throws(() => runTransaction({ ...f, index: 1, write: () => {
    writeFileSync(join(f.projectDir, 'circuit.txt'), 'mutated'); writeFileSync(join(f.snapshotDir, 'circuit.txt'), 'corrupt');
    throw new Error('process failed');
  }, review: () => ({}), validate: () => ({ passed: true }) }), /恢复未完成/);
  assert.equal(JSON.parse(readFileSync(f.workspace.child('transaction.json'), 'utf8')).state, 'rollback-failed');
  assert.equal(directoryDigest(f.source), f.digest);
});
test('并发进程不能使用同一个运行目录', t => {
  const f = fixture(t); const release = acquireRunLock(f.workspace);
  assert.throws(() => acquireRunLock(f.workspace), /活动进程/); release();
  acquireRunLock(f.workspace)();
});
