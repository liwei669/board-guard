// 工程副本和恢复点的文件系统边界。只清理本次运行拥有的固定子目录。
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, renameSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export function realTarget(input) {
  let current = resolve(input); const suffix = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) throw new Error('找不到路径的现有父目录');
    suffix.unshift(basename(current)); current = parent;
  }
  return resolve(realpathSync(current), ...suffix);
}
const normalized = path => process.platform === 'win32' ? realTarget(path).toLowerCase() : realTarget(path);
export function contains(parent, child) {
  const p = normalized(parent); const c = normalized(child);
  return p === c || c.startsWith(p.endsWith(sep) ? p : `${p}${sep}`);
}
export function assertDisjoint(source, output) {
  if (contains(source, output) || contains(output, source)) throw new Error('输出目录与原工程目录重叠，未创建目录或修改工程');
}

export function fileManifest(root) {
  const result = new Map();
  const walk = folder => {
    for (const name of readdirSync(folder).sort()) {
      if (/^(?:\.git|\.credentials(?:\..*)?|\.env(?:\..*)?)$/i.test(name)) throw new Error('工程目录包含仓库或凭据文件，拒绝整体复制');
      const file = join(folder, name); const stat = lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error('工程目录包含符号链接或目录联接，拒绝追随');
      if (stat.isDirectory()) walk(file);
      else if (stat.isFile()) result.set(relative(root, file).replace(/\\/g, '/'), sha256(readFileSync(file)));
      else throw new Error('工程目录包含不支持的文件类型');
    }
  };
  walk(resolve(root)); return result;
}
export function manifestDigest(manifest) {
  return sha256([...manifest].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, hash]) => `${name}\0${hash}`).join('\n'));
}
export const directoryDigest = root => manifestDigest(fileManifest(root));

export function atomicJson(file, data, { rename = renameSync, wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    for (let attempt = 0; ; attempt++) {
      try { rename(temp, file); break; }
      catch (error) {
        // Windows 杀毒/索引程序短暂占用时，保留旧目标而不是先删掉；总等待不超过 0.7 秒。
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 7) throw error;
        wait(25 * (attempt + 1));
      }
    }
  }
  finally { if (existsSync(temp)) unlinkSync(temp); }
}

export function ownOutput(source, output) {
  assertDisjoint(source, output);
  const marker = join(output, '.boardguard-run.json');
  let owner;
  if (existsSync(marker)) {
    owner = JSON.parse(readFileSync(marker, 'utf8'));
    if (owner.version !== 1 || owner.source !== normalized(source) || typeof owner.id !== 'string') throw new Error('输出目录所有权不匹配');
  } else {
    if (existsSync(output) && readdirSync(output).length) throw new Error('输出目录不是空目录且没有本工具的所有权标记，请使用新的输出目录');
    mkdirSync(output, { recursive: true });
    owner = { version: 1, id: randomUUID(), source: normalized(source) }; atomicJson(marker, owner);
  }
  const assertOwned = () => {
    assertDisjoint(source, output);
    const current = JSON.parse(readFileSync(marker, 'utf8'));
    if (current.id !== owner.id || current.source !== owner.source) throw new Error('运行目录所有权发生变化');
  };
  const child = (...parts) => {
    assertOwned(); const target = join(output, ...parts);
    if (!contains(output, target) || normalized(target) === normalized(output)) throw new Error('子目录逃出运行目录');
    return target;
  };
  return { id: owner.id, root: resolve(output), assertOwned, child,
    clear: (...parts) => { const target = child(...parts); rmSync(target, { recursive: true, force: true }); } };
}

export function copyVerified(source, target, expected) {
  if (directoryDigest(source) !== expected) throw new Error('复制前工程已变化');
  cpSync(source, target, { recursive: true, errorOnExist: true, force: false });
  if (directoryDigest(source) !== expected || directoryDigest(target) !== expected) throw new Error('复制后的工程摘要与批准快照不一致');
}

export function restoreVerified(workspace, projectDir, snapshotDir, expected) {
  workspace.assertOwned();
  if (!contains(workspace.root, projectDir) || !contains(workspace.root, snapshotDir) || contains(projectDir, snapshotDir)) throw new Error('恢复路径无效');
  if (directoryDigest(snapshotDir) !== expected) throw new Error('恢复点摘要不符，拒绝使用损坏快照');
  rmSync(projectDir, { recursive: true, force: true }); cpSync(snapshotDir, projectDir, { recursive: true });
  if (directoryDigest(projectDir) !== expected) throw new Error('回滚后摘要核验失败');
}

export function acquireRunLock(workspace) {
  const file = workspace.child('.run.lock');
  if (existsSync(file)) {
    const stale = JSON.parse(readFileSync(file, 'utf8'));
    let alive = false;
    try { process.kill(stale.pid, 0); alive = true; } catch (error) { if (error.code !== 'ESRCH') alive = true; }
    if (alive) throw new Error('此运行目录已有活动进程，拒绝并发执行');
    unlinkSync(file);
  }
  const token = randomUUID(); const fd = openSync(file, 'wx');
  try { writeFileSync(fd, JSON.stringify({ pid: process.pid, token })); } finally { closeSync(fd); }
  return () => { if (existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).token === token) unlinkSync(file); };
}

export function runTransaction({ workspace, projectDir, snapshotDir, index, write, review, validate }) {
  workspace.assertOwned();
  if (!contains(workspace.root, projectDir) || !contains(workspace.root, snapshotDir)
    || contains(projectDir, snapshotDir) || contains(snapshotDir, projectDir)) throw new Error('事务路径无效');
  const expected = directoryDigest(projectDir);
  mkdirSync(dirname(snapshotDir), { recursive: true });
  cpSync(projectDir, snapshotDir, { recursive: true, errorOnExist: true, force: false });
  if (directoryDigest(snapshotDir) !== expected) throw new Error('恢复点复制不完整');
  const journal = workspace.child('transaction.json');
  atomicJson(journal, { version: 1, state: 'pending', index, snapshotDigest: expected });
  try {
    const writeback = write();
    const after = review();
    const gate = validate(after);
    if (!gate.passed) {
      restoreVerified(workspace, projectDir, snapshotDir, expected);
      atomicJson(journal, { version: 1, state: 'rolled-back', index, snapshotDigest: expected });
      return { accepted: false, writeback, after, gate, snapshotDigest: expected };
    }
    atomicJson(journal, { version: 1, state: 'committed', index, snapshotDigest: expected, resultDigest: directoryDigest(projectDir) });
    return { accepted: true, writeback, after, gate, snapshotDigest: expected };
  } catch (error) {
    let restored = false;
    try { restoreVerified(workspace, projectDir, snapshotDir, expected); restored = true; }
    catch (rollback) { atomicJson(journal, { version: 1, state: 'rollback-failed', index, snapshotDigest: expected });
      throw new Error(`事务失败且恢复未完成：${error.message}；${rollback.message}`); }
    atomicJson(journal, { version: 1, state: 'rolled-back', index, snapshotDigest: expected });
    return { accepted: false, error: String(error.message), restored, snapshotDigest: expected,
      gate: { passed: false, reasons: ['写回或复检异常，已恢复并核对摘要'], checks: {} } };
  }
}

export function recoverPending(workspace) {
  const file = workspace.child('transaction.json');
  if (!existsSync(file)) return null;
  const journal = JSON.parse(readFileSync(file, 'utf8'));
  if (!['pending', 'rollback-failed'].includes(journal.state)) return null;
  if (journal.version !== 1 || !Number.isInteger(journal.index) || journal.index < 1 || !/^[a-f0-9]{64}$/.test(journal.snapshotDigest)) throw new Error('恢复日志无效');
  restoreVerified(workspace, workspace.child('project'), workspace.child('snapshots', `step-${journal.index}`), journal.snapshotDigest);
  atomicJson(file, { ...journal, state: 'recovered' }); return { index: journal.index, restored: true };
}
