import { readFileSync, statSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { auditNetlist, assertExpectedPinChange, normalizeNetlist } from '../src/audit.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = path => readFileSync(resolve(root, path), 'utf8');
const provenance = JSON.parse(read('docs/demo/provenance.json'));
for (const entry of provenance.files) {
  const target = resolve(root, entry.path);
  const rel = relative(root, target);
  assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel), 'Evidence path must stay inside the repository');
  const bytes = readFileSync(target);
  assert.equal(bytes.length, entry.bytes, entry.path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.path);
}
const before = read('docs/demo/before.netlist.json');
const after = read('docs/demo/after.netlist.json');
const config = JSON.parse(read('configs/demo.config.json'));
const original = auditNetlist(before, config);
const repaired = auditNetlist(after, config);
assert.equal(original.findings.length, 1);
assert.equal(repaired.status, 'SUPPORTED_RULE_PASSED');
const diff = assertExpectedPinChange(before, after, original.proposals[0]);
const reopened = read('docs/demo/reopened.netlist.json');
assert.deepEqual(normalizeNetlist(reopened).components, normalizeNetlist(after).components);
for (const dir of ['before-project', 'after-project']) {
  const base = `docs/demo/${dir}`;
  assert.ok(statSync(resolve(root, base, 'boardguard-pullup-demo-20261203.eprj3')).isFile());
  assert.ok(statSync(resolve(root, base, 'sch')).isDirectory());
  assert.ok(statSync(resolve(root, base, 'pcb')).isDirectory());
}
console.log(JSON.stringify({ status: 'EVIDENCE_REPLAY_VERIFIED', checkedEvidenceFiles: provenance.files.length,
  diff, reopenedNetlistMatches: true,
  scope: '离线复核保存的真实证据；本命令不启动 EDA，不宣称重新完成实机修复或 ERC 检查。' }, null, 2));
