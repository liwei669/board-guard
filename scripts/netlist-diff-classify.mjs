#!/usr/bin/env node
// Explain a schematic↔PCB netlist diff: group the pin findings that
// src/pcb-diff.mjs reports into净名差异 / 两极元件引脚序 / 位号变更 / 封装多出焊盘,
// and print what cannot be explained as residual differences.
//
// Usage:
//   node scripts/netlist-diff-classify.mjs --schematic <sch.enet> --pcb <pcb.enet> [options]
//
// Options:
//   --schematic <path>   schematic netlist export (JLCEDA 2.0.0 .enet JSON)
//   --pcb <path>         PCB netlist export
//   --mechanical <des>    repeatable: designators that legitimately repeat on the PCB
//   --label <name>       board name used in the report header (default: file name)
//   --json <path>        also write the structured classification here
//
// Exit codes: 0 = 差异全部可归因（没有残余差异）, 2 = 存在无法归因的残余差异,
//             1 = 用法或执行错误. It never calls the EDA CLI and never modifies a project.

import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { diffNetlists } from '../src/pcb-diff.mjs';
import { classifyNetlistDiff } from '../src/netlist-diff-classify.mjs';

function parseArgs(argv) {
  const options = { mechanical: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const take = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} expects a value`);
      index += 1;
      return value;
    };
    switch (arg) {
      case '--schematic': options.schematic = take(); break;
      case '--pcb': options.pcb = take(); break;
      case '--mechanical': options.mechanical.push(take()); break;
      case '--label': options.label = take(); break;
      case '--json': options.json = take(); break;
      case '--help': options.help = true; break;
      default: throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function printHelp() {
  console.log([
    '用法: node scripts/netlist-diff-classify.mjs --schematic <sch.enet> --pcb <pcb.enet> [选项]',
    '',
    '选项:',
    '  --schematic <path>  原理图网表（嘉立创EDA 2.0.0 .enet JSON）',
    '  --pcb <path>        PCB 网表',
    '  --mechanical <位号> 可重复：PCB 上合法重复的机械件位号（如安装孔 U22）',
    '  --label <名字>      报告标题用的板名（默认取原理图文件名）',
    '  --json <path>       额外写出结构化分类结果',
    '',
    '退出码: 0 差异全部可归因 / 2 存在无法归因的残余差异 / 1 用法或执行错误',
  ].join('\n'));
}

// Attribute each pin-level finding from src/pcb-diff.mjs to one of the
// classified causes. Anything that does not match stays "unexplained" and is
// printed verbatim — the report never rounds a difference away.
function attributeFindings(findings, classification) {
  const swaps = new Set(classification.pinSwaps.map(item => item.component));
  const renameSchematic = new Map(classification.componentRenames
    .map(item => [item.schematicDesignator, item.pcbDesignator]));
  const renamePcb = new Map(classification.componentRenames
    .map(item => [item.pcbDesignator, item.schematicDesignator]));
  const extraPads = new Map(classification.extraPads
    .map(item => [`${item.component}.${item.pin}`, item]));
  // 每个网对的「差异来源」：引脚序互换、封装多出焊盘、位号变更。
  const netSources = new Map();
  const addSource = (schematicNet, pcbNet, source) => {
    const key = `${schematicNet} -> ${pcbNet}`;
    if (!netSources.has(key)) netSources.set(key, new Set());
    netSources.get(key).add(source);
  };
  for (const swap of classification.pinSwaps) {
    for (const net of swap.schematicNets) {
      const mapped = classification.netMapping.find(item => item.schematicNet === net);
      if (mapped) addSource(mapped.schematicNet, mapped.pcbNet, 'pin-swap');
    }
  }
  for (const pad of classification.extraPads) {
    const mapped = classification.netMapping.find(item => item.pcbNet === pad.pcbNet);
    if (mapped) addSource(mapped.schematicNet, mapped.pcbNet, 'extra-pad');
  }
  for (const rename of classification.componentRenames) {
    const mapped = classification.netMapping.find(item =>
      rename.schematicNets.includes(item.schematicNet) || rename.pcbNets.includes(item.pcbNet));
    if (!mapped) continue;
    for (const item of classification.netMapping) {
      if (rename.schematicNets.includes(item.schematicNet) || rename.pcbNets.includes(item.pcbNet)) {
        addSource(item.schematicNet, item.pcbNet, 'connector-rename');
      }
    }
  }

  return findings.map(finding => {
    const endpoint = `${finding.component}.${finding.pin ?? ''}`;
    let cause;
    if (finding.rule === 'PCB_COMPONENT_MISSING') {
      cause = renameSchematic.has(finding.component) ? 'connector-rename' : 'unexplained';
    } else if (finding.rule === 'PCB_PIN_MISSING') {
      cause = renameSchematic.has(finding.component) ? 'connector-rename' : 'unexplained';
    } else if (finding.rule === 'PCB_PIN_EXTRA') {
      cause = extraPads.has(endpoint) ? 'footprint-extra-pad'
        : (renamePcb.has(finding.component) ? 'connector-rename' : 'unexplained');
    } else if (finding.rule === 'PCB_NET_MISMATCH') {
      if (swaps.has(finding.component)) cause = 'two-pin-swap';
      else if (extraPads.has(endpoint)) cause = 'footprint-extra-pad';
      else {
        const key = `${finding.schematicNet} -> ${finding.pcbNet}`;
        const sources = [...(netSources.get(key) ?? [])].sort();
        cause = sources.length ? `net-membership(${sources.join('+')})` : 'unexplained';
      }
    } else {
      cause = 'unexplained';
    }
    return { ...finding, cause };
  });
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[netlist-diff-classify] ${error.message}`);
    console.error('用 --help 查看用法。');
    process.exit(1);
  }
  if (options.help) {
    printHelp();
    process.exit(0);
  }
  if (!options.schematic || !options.pcb) {
    console.error('[netlist-diff-classify] --schematic 和 --pcb 都是必填项。');
    process.exit(1);
  }

  let schematicText;
  let pcbText;
  try {
    schematicText = readFileSync(options.schematic, 'utf8');
    pcbText = readFileSync(options.pcb, 'utf8');
  } catch (error) {
    console.error(`[netlist-diff-classify] 读取网表失败: ${error.message}`);
    process.exit(1);
  }

  const netlistOptions = { mechanicalDuplicates: options.mechanical.length ? options.mechanical : undefined };
  let diff;
  let classification;
  try {
    diff = diffNetlists(schematicText, pcbText, netlistOptions);
    classification = classifyNetlistDiff(schematicText, pcbText, netlistOptions);
  } catch (error) {
    console.error(`[netlist-diff-classify] 解析或比较网表失败: ${error.message}`);
    process.exit(1);
  }

  const attributed = attributeFindings(diff.findings, classification);
  const unexplained = attributed.filter(item => item.cause === 'unexplained');
  const byCause = new Map();
  for (const item of attributed) byCause.set(item.cause, (byCause.get(item.cause) ?? 0) + 1);
  const label = options.label ?? basename(options.schematic).replace(/\.enet$/, '');

  console.log(`[netlist-diff-classify] ${label}`);
  console.log(`  原理图: ${classification.counts.schematicComponents} 器件 / ${classification.counts.schematicNets} 网络`);
  console.log(`  PCB:    ${classification.counts.pcbComponents} 器件 / ${classification.counts.pcbNets} 网络`);
  console.log(`  逐脚差异: ${diff.findings.length} 条（PCB_PIN_MISSING ${diff.findings.filter(f => f.rule === 'PCB_PIN_MISSING').length} / PCB_PIN_EXTRA ${diff.findings.filter(f => f.rule === 'PCB_PIN_EXTRA').length} / PCB_NET_MISMATCH ${diff.findings.filter(f => f.rule === 'PCB_NET_MISMATCH').length} / PCB_COMPONENT_MISSING ${diff.findings.filter(f => f.rule === 'PCB_COMPONENT_MISSING').length}）`);
  console.log(`  连通性判定: ${classification.status === 'EQUIVALENT' ? '等价（差异只来自网名/引脚序/位号/封装焊盘）' : '存在无法归因的残余差异'}`);
  console.log(`  归因: ${[...byCause].map(([cause, count]) => `${cause}=${count}`).join(', ')}`);
  console.log('');
  console.log(`  网名映射 ${classification.counts.mappedNets} 对，其中改名 ${classification.counts.renamedNets} 对:`);
  for (const item of classification.netMapping.filter(entry => entry.renamed)) {
    console.log(`    ${item.schematicNet} -> ${item.pcbNet}`);
  }
  if (!classification.netMapping.some(item => item.renamed)) console.log('    （无）');
  console.log('');
  console.log(`  两极元件引脚序互换 ${classification.pinSwaps.length} 个:`);
  for (const item of classification.pinSwaps) {
    console.log(`    ${item.component}: 原理图 [${item.schematicNets.join(', ')}] / PCB [${item.pcbNets.join(', ')}]`);
  }
  if (!classification.pinSwaps.length) console.log('    （无）');
  console.log('');
  console.log(`  位号变更 ${classification.componentRenames.length} 处:`);
  for (const item of classification.componentRenames) {
    const extra = item.pinsConnectedOnlyOnPcb.length ? `，仅 PCB 接脚: ${item.pinsConnectedOnlyOnPcb.join(', ')}` : '';
    console.log(`    ${item.schematicDesignator} -> ${item.pcbDesignator}${extra}`);
  }
  if (!classification.componentRenames.length) console.log('    （无）');
  console.log('');
  console.log(`  封装多出焊盘 ${classification.extraPads.length} 个:`);
  for (const item of classification.extraPads) {
    console.log(`    ${item.component}.${item.pin} -> ${item.pcbNet || '(未接)'}`);
  }
  if (!classification.extraPads.length) console.log('    （无）');
  console.log('');
  if (classification.pinsConnectedOnlyOnPcb.length) {
    console.log('  仅 PCB 连接、原理图悬空的引脚:');
    for (const item of classification.pinsConnectedOnlyOnPcb) {
      console.log(`    ${item.schematicDesignator}(${item.pcbDesignator}).${item.pin} -> ${item.pcbNet}`);
    }
    console.log('');
  }
  if (unexplained.length) {
    console.log(`  无法归因的残余差异 ${unexplained.length} 条:`);
    for (const item of unexplained) {
      console.log(`    ${item.rule} ${item.component}.${item.pin ?? ''} ${item.schematicNet ?? '-'} -> ${item.pcbNet ?? '-'}`);
    }
    console.log('');
  }

  if (options.json) {
    writeFileSync(options.json, `${JSON.stringify({
      label,
      generatedAt: new Date().toISOString(),
      inputs: { schematic: options.schematic, pcb: options.pcb, mechanicalDuplicates: options.mechanical },
      pinFindings: attributed,
      attribution: Object.fromEntries(byCause),
      classification,
    }, null, 2)}\n`);
    console.log(`  结构化结果: ${options.json}`);
  }

  console.log(unexplained.length
    ? '[netlist-diff-classify] 存在无法归因的残余差异，需要人工确认。'
    : '[netlist-diff-classify] 全部差异已归因，连通性等价。');
  process.exit(unexplained.length ? 2 : 0);
}

main();