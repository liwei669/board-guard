#!/usr/bin/env node
// Public distribution inventory and privacy regression. Reports locations only, never matched secrets.
import { readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));
const inventory = JSON.parse(readFileSync(join(root, 'docs/publication-manifest.json'), 'utf8'));
const expected = new Map(inventory.files.map(file => [file.path, file]));
const failures = [];
const add = (file, issue, line) => failures.push({ file, issue, ...(line ? { line } : {}) });
const excluded = new Set(['.git', 'out', 'node_modules', 'exports', 'artifacts', '.vscode', '.idea']);
const paths = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (excluded.has(entry.name)) continue;
    const file = join(dir, entry.name);
    if (lstatSync(file).isSymbolicLink()) { add(relative(root, file).replaceAll('\\', '/'), 'symlink-not-approved'); continue; }
    if (entry.isDirectory()) walk(file);
    else paths.push(relative(root, file).replaceAll('\\', '/'));
  }
}
walk(root);

const forbiddenPaths = /(?:^|\/)(?:\.credentials(?:\.|$)|\.env(?:\.|$)|answer-key|ground_truth|injected|private|internal|specs)(?:\/|$)|(?:立项书|报名-|开发记录|完成定义|验收表)|\.(?:pdf|pem|p12|pfx|key|log|zip)$/i;
const patterns = [
  ['credential-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/],
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['personal-user-path', /[A-Z]:[\\/]+Users[\\/]+(?!YOUR_NAME(?:[\\/]|$)|PUBLIC_USER(?:[\\/]|$)|Public(?:[\\/]|$))[^\\/\s"'`]+/i],
  ['user-home-path', /\/(?:home|Users)\/(?!USER(?:\/|$)|YOUR_NAME(?:\/|$))[^/\s"'`]+/],
  ['temporary-machine-path', /[A-Z]:[\\/]+[^\r\n"`]*AppData[\\/]+Local[\\/]+Temp/i],
];
for (const file of paths) {
  const entry = expected.get(file);
  if (!entry) add(file, 'file-not-approved-for-publication');
  if (forbiddenPaths.test(file)) add(file, 'private-or-undistributed-file');
  const bytes = readFileSync(resolve(root, file));
  if (/\.(?:png|jpg|jpeg|gif|webp)$/i.test(file)) {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (entry?.reviewedBinarySha256 !== sha256) add(file, 'image-not-reviewed-or-changed');
    continue;
  }
  const text = bytes.toString('utf8');
  if (/\.(?:eprj3|esch2|epcb2|ecfg|epan2|enet|json)$/.test(file)) {
    if (/"(?:owner_uuid|creator_uuid|modifier_uuid)"\s*:\s*"(?!0{32}")[^"\s]+"/.test(text)) add(file, 'native-account-metadata-not-anonymous');
    for (const user of text.matchAll(/"user"\s*:\s*\{([^}]*)\}/g)) {
      const data = user[1];
      const systemLibrary = /"username"\s*:\s*"(?:LCSC|EasyEDA|JLCEDA)"/i.test(data);
      if (!systemLibrary && /"uuid"\s*:\s*"(?!0{32}")[^"\s]+"/.test(data)) add(file, 'embedded-document-account-not-anonymous');
    }
  }
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    for (const [issue, pattern] of patterns) if (pattern.test(line)) add(file, issue, index + 1);
  }
  if (file.endsWith('.eprj3')) {
    try {
      const project = JSON.parse(text);
      for (const key of ['owner_uuid', 'creator_uuid', 'modifier_uuid']) if (project[key] && project[key] !== '00000000000000000000000000000000') add(file, 'project-account-owner-not-anonymous');
      if (project.profile?.owner?.uuid && project.profile.owner.uuid !== '00000000000000000000000000000000') add(file, 'project-profile-owner-not-anonymous');
    } catch { add(file, 'project-json-invalid'); }
  }
}
for (const file of expected.keys()) if (!existsSync(resolve(root, file))) add(file, 'approved-file-missing');
if (new Set(inventory.files.map(f => f.path)).size !== inventory.files.length) add('docs/publication-manifest.json', 'duplicate-public-file');
console.log(JSON.stringify({ ok: failures.length === 0, checkedFiles: paths.length,
  approvedFiles: inventory.files.length, failures,
  limitation: 'Pattern and approved-content checks; not a guarantee against unknown sensitive content. New binaries and raw records still require human review.' }, null, 2));
process.exitCode = failures.length ? 1 : 0;
