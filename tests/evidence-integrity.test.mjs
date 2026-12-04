import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 归档证据（docs/demo/*）的字节数与哈希都记在 provenance.json 里。
// 这层校验以前只存在于 `npm run verify`，不在回归里 —— 结果 a150f94 修正了
// verification.json 的计数却忘了重记哈希，`npm run verify` 静默失败了很久。
// 把它放进 node --test，任何一次“改了证据文件却没重记清单”都会当场变红。
const root = fileURLToPath(new URL('..', import.meta.url));
const provenance = JSON.parse(readFileSync(resolve(root, 'docs/demo/provenance.json'), 'utf8'));

test('归档证据的字节数与哈希和 provenance.json 记录一致', () => {
  assert.ok(provenance.files.length > 0);
  for (const entry of provenance.files) {
    const bytes = readFileSync(resolve(root, entry.path));
    assert.equal(bytes.length, entry.bytes, `${entry.path} 字节数与归档清单不一致`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, `${entry.path} 哈希与归档清单不一致`);
  }
});

test('重记哈希时必须写明原因，不允许静默改清单', () => {
  for (const amendment of provenance.amendments ?? []) {
    assert.ok(amendment.file, 'amendments 缺少 file');
    assert.ok(amendment.reason && amendment.reason.length >= 20, 'amendments 缺少可核查的 reason');
    assert.ok(provenance.files.some(entry => entry.path === amendment.file), `amendments 指向了清单里不存在的文件：${amendment.file}`);
  }
});