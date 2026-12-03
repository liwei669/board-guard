#!/usr/bin/env node
/**
 * erc-diff.mjs —— 对比两次真实 DRC 结果，给出严格增量
 *
 * 用法：
 *   node scripts/erc-diff.mjs <before.json> <after.json> [--json]
 *
 * 输入由 scripts/erc-check.mjs 生成。
 * 判定口径：
 *   - 一条违规 = type + rule + net + primitives 全集合
 *   - ADDED：修复后新出现的违规（这是"是否引入新问题"的唯一硬指标）
 *   - REMOVED：修复后消失的违规
 *   - 同时按 primitive 粒度统计图元条数变化
 *
 * 退出码：0 = 未新增违规；1 = 存在新增违规；2 = 输入不合法
 */

import { readFileSync } from 'node:fs';

const [, , beforePath, afterPath, flag] = process.argv;
if (!beforePath || !afterPath) {
  console.error('usage: node scripts/erc-diff.mjs <before.json> <after.json> [--json]');
  process.exit(2);
}

function load(p) {
  const data = JSON.parse(readFileSync(p, 'utf8'));
  if (!data || !Array.isArray(data.pages)) throw new Error(`不是 erc-check 输出：${p}`);
  const failed = data.pages.filter((page) => page.error);
  if (failed.length) {
    throw new Error(`${p} 有 ${failed.length} 个图页未取到 DRC 结果，不能用于对比`);
  }
  return data;
}

let before;
let after;
try {
  before = load(beforePath);
  after = load(afterPath);
} catch (error) {
  console.error(String(error.message || error));
  process.exit(2);
}

function flatten(data) {
  const rows = [];
  for (const page of data.pages) {
    for (const v of page.violations || []) {
      const primitives = (v.primitives || [])
        .map((x) => x.primitiveId || `${x.designator}.${x.name}`)
        .sort();
      rows.push({
        page: page.page,
        type: v.type,
        rule: v.rule,
        net: v.net || '',
        primitives,
        key: [
          v.type,
          v.rule,
          v.net || '',
          primitives.join(','),
        ].join('|'),
      });
    }
  }
  return rows;
}

const b = flatten(before);
const a = flatten(after);
const bKeys = new Set(b.map((r) => r.key));
const aKeys = new Set(a.map((r) => r.key));

const added = a.filter((r) => !bKeys.has(r.key));
const removed = b.filter((r) => !aKeys.has(r.key));

const countItems = (rows) => rows.reduce((n, r) => n + r.primitives.length, 0);

const realErrors = (rows) => rows.filter((r) => r.type !== 'warn').length;

const summary = {
  before: {
    violations: b.length,
    items: countItems(b),
    errors: realErrors(b),
  },
  after: {
    violations: a.length,
    items: countItems(a),
    errors: realErrors(a),
  },
  added: added.length,
  removed: removed.length,
  addedItems: countItems(added),
  removedItems: countItems(removed),
  addedDetail: added.map(({ page, type, rule, net, primitives }) => ({
    page, type, rule, net, primitives: primitives.length,
  })),
  removedDetail: removed.map(({ page, type, rule, net, primitives }) => ({
    page, type, rule, net, primitives: primitives.length,
  })),
  verdict: added.length === 0 ? 'NO_NEW_DRC_ISSUE' : 'NEW_DRC_ISSUE',
};

if (flag === '--json') {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`修改前：${summary.before.violations} 条违规 / ${summary.before.items} 个图元 / ${summary.before.errors} 条 error`);
  console.log(`修改后：${summary.after.violations} 条违规 / ${summary.after.items} 个图元 / ${summary.after.errors} 条 error`);
  console.log(`新增：${summary.added} 条（${summary.addedItems} 个图元）`);
  console.log(`消失：${summary.removed} 条（${summary.removedItems} 个图元）`);
  for (const r of summary.removedDetail) {
    console.log(`  - ${r.rule} @ ${r.net || '(无网络名)'} (${r.primitives} 个图元)`);
  }
  for (const r of summary.addedDetail) {
    console.log(`  + ${r.rule} @ ${r.net || '(无网络名)'} (${r.primitives} 个图元)`);
  }
  console.log(`结论：${summary.verdict}`);
}

process.exit(summary.added === 0 ? 0 : 1);
