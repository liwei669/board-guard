import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { auditNetlist, assertExpectedPinChange } from '../src/audit.mjs';

const config=JSON.parse(readFileSync('configs/demo.config.json','utf8'));
const before=readFileSync('docs/demo/before.netlist.json','utf8');
const after=readFileSync('docs/demo/after.netlist.json','utf8');
const incomplete=structuredClone(config);delete incomplete.rails['5V'];
const results=[
  {name:'真实故障工程的网表',expected:'ISSUES_FOUND',report:auditNetlist(before,config)},
  {name:'真实修复工程重新导出的网表',expected:'SUPPORTED_RULE_PASSED',report:auditNetlist(after,config)},
  {name:'缺失电压声明（从故障网表派生的边界案例）',expected:'REVIEW_REQUIRED',report:auditNetlist(before,incomplete)}
];
for(const item of results){assert.equal(item.report.status,item.expected);console.log(`${item.name}: ${item.report.status}`);}
const diff=assertExpectedPinChange(before,after,results[0].report.proposals[0]);
mkdirSync('out',{recursive:true});
writeFileSync('out/replay-results.json',JSON.stringify({replayedAt:new Date().toISOString(),results,diff},null,2));
console.log('3 个复现案例通过；真实前后网表仅改变 1 个目标引脚的连接。');
