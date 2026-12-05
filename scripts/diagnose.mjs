#!/usr/bin/env node
// 只读诊断入口；显式 --provider 才发送连接数据到模型。
import { diagnoseProject } from '../src/diagnose-project.mjs';
const args = process.argv.slice(2);
const usage = 'node scripts/diagnose.mjs <project.eprj3|native-netlist.json> [--config config.json] [--out out/diagnosis/run] [--provider doubao|deepseek|openai|relay|custom] [--max-rounds 12]';
async function main() {
  if (args.includes('--help')) { console.log(usage); return 0; }
  const options = {}; const names = { '--config': 'config', '--out': 'outputDir', '--provider': 'provider', '--max-rounds': 'maxRounds' };
  for (let i = 0; i < args.length; i++) {
    if (names[args[i]]) { const key = names[args[i]]; if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`缺少参数：${args[i]}`); options[key] = args[++i]; }
    else if (args[i].startsWith('-') || options.input) throw new Error(`不支持的参数：${args[i]}`);
    else options.input = args[i];
  }
  if (!options.input) throw new Error(usage);
  if (options.maxRounds !== undefined) { options.maxRounds = Number(options.maxRounds); if (!Number.isInteger(options.maxRounds) || options.maxRounds < 1 || options.maxRounds > 40) throw new Error('max-rounds 应为 1–40 的整数'); }
  const controller = new AbortController(); process.once('SIGINT', () => controller.abort());
  const { result, outputDir } = await diagnoseProject({ ...options, signal: controller.signal,
    onEvent: event => { if (event.type === 'model-turn') process.stderr.write(`[diagnose] 调查轮次 ${event.round}\n`); } });
  console.log(JSON.stringify({ status: result.report.status, exitCode: result.exitCode, mode: result.investigation.status,
    confirmedConstraints: result.report.findings.length, ruleRisks: result.report.ruleFindings.length,
    unverified: result.report.unverified.length, originalUnchanged: result.source.originalUnchanged, outputDir }, null, 2));
  return result.exitCode;
}
try { process.exitCode = await main(); } catch (error) { console.error(`[diagnose] ${error.message}`); process.exitCode = 1; }
