import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDetection } from '../src/detection.mjs';

// 这些样例与期望缺陷位置由外部作者独立构造（见各目录 provenance.json）。
// 本仓库只做三件事：逐字节导入、用确定性路径检验能否命中声明位置、把差异如实报告出来。
const root = fileURLToPath(new URL('..', import.meta.url));
const entries = ['case-05', 'case-06', 'case-07', 'case-08', 'case-09', 'case-10', 'layout-optimizable'];
const metadata = new Set(['manifest.json', 'review.json', 'provenance.json']);
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');

function walk(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]);
}

test('每个独立样例都与交付清单逐字节一致，且没有清单外文件', () => {
  let checked = 0;
  for (const entry of entries) {
    const dir = join(root, 'samples', entry);
    assert.ok(existsSync(join(dir, 'manifest.json')), `${entry} 缺少 manifest.json`);
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const listed = new Set(manifest.files.map(item => item.path));
    for (const item of manifest.files) {
      const buffer = readFileSync(join(dir, item.path));
      assert.equal(buffer.length, item.bytes, `${entry}/${item.path} 字节数不一致`);
      assert.equal(sha256(buffer), item.sha256, `${entry}/${item.path} 哈希不一致`);
      checked += 1;
    }
    for (const file of walk(dir)) {
      if (listed.has(file) || metadata.has(file)) continue;
      assert.fail(`${entry} 出现交付清单外的文件：${file}`);
    }
  }
  assert.equal(checked, 135);
});

test('独立样例的声明缺陷位置都被当前检测路径命中（定位命中门）', () => {
  const results = runDetection(root);
  assert.equal(results.length, 7);
  const failed = results.filter(result => !result.passed);
  assert.deepEqual(failed.map(result => result.id), [], `未通过：${JSON.stringify(failed, null, 2)}`);
  const byId = Object.fromEntries(results.map(result => [result.id, result]));
  // case-05 允许 REPAIR_REQUIRES_REVIEW，但必须真的报了它，而不是我们把它当成通过。
  assert.deepEqual(byId['case-05'].detail.unverified, ['REPAIR_REQUIRES_REVIEW']);
  assert.equal(byId['case-05'].detail.findings[0], 'PULLUP_RAIL_TOO_HIGH');
  assert.deepEqual(byId['case-06'].detail.findings, ['TRANSCEIVER_ENABLE_STRAPPED']);
  assert.deepEqual(byId['case-07'].detail.findings, ['I2C_ADDRESS_CONFLICT']);
  assert.deepEqual(byId['case-08'].detail.findings, ['TRANSLATOR_DIRECTION_STRAPPED']);
  assert.ok(byId['case-09'].detail.summary.includes('PCB_NET_MISMATCH C901.1 FILTER_IN->SUPPLY_5V'));
  assert.equal(byId['case-10'].detail.totalCount, 1);
  assert.equal(byId['layout-optimizable'].detail.totalCount, 157);
  assert.deepEqual(byId['layout-optimizable'].detail.counts, { components: 49, nets: 33 });
});

test('定位命中门命令行退出码为 0', () => {
  const output = execFileSync(process.execPath, ['scripts/check-detection.mjs'], { cwd: root, encoding: 'utf8' });
  assert.match(output, /7\/7 通过/);
});

test('没有未建模声明的三个案例走原有整板可信门（check-case）也通过', () => {
  for (const id of ['case-06', 'case-07', 'case-08']) {
    const output = execFileSync(process.execPath, ['scripts/check-case.mjs', id], { cwd: root, encoding: 'utf8' });
    const result = JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1));
    assert.equal(result.status, 'PASSED', `${id} 未通过整板可信门：${result.reason}`);
  }
});

test('case-05 明确不进整板可信门：它留下了未解决的证据声明', () => {
  assert.equal(existsSync(resolve(root, 'tests/cases/case-05.json')), false,
    'case-05 有 REPAIR_REQUIRES_REVIEW，若注册进 check-case 只能靠放宽门槛才通过，因此只登记在定位命中门里');
});