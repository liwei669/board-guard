#!/usr/bin/env node
// Stable JSON CLI for agent hosts that can run a command but do not speak MCP.
//
// Usage:
//   node scripts/agent-bridge.mjs info
//   node scripts/agent-bridge.mjs list-cases
//   node scripts/agent-bridge.mjs list-rules
//   node scripts/agent-bridge.mjs check-case case-01
//   node scripts/agent-bridge.mjs print-prompt case-01
//   node scripts/agent-bridge.mjs review-project <project.eprj3> <config.json> [outputDir]
//
// stdout is always one JSON document; diagnostics go to stderr.

import { callTool } from '../src/agent-tools.mjs';

const [command, ...args] = process.argv.slice(2);

const commands = {
  info: () => callTool('boardguard_info'),
  'list-cases': () => callTool('boardguard_list_cases'),
  'list-rules': () => callTool('boardguard_list_rules'),
  'check-case': () => {
    if (!args[0]) throw new Error('用法：check-case <case-01>');
    return callTool('boardguard_check_case', { caseId: args[0] });
  },
  'print-prompt': () => {
    if (!args[0]) throw new Error('用法：print-prompt <case-01>');
    return callTool('boardguard_print_prompt', { caseId: args[0] });
  },
  'review-project': () => {
    if (args.length < 2) throw new Error('用法：review-project <project.eprj3> <config.json> [outputDir]');
    return callTool('boardguard_review_project', {
      project: args[0],
      config: args[1],
      ...(args[2] ? { outputDir: args[2] } : {}),
    });
  },
};

try {
  if (!command || command === '--help' || command === '-h') {
    console.error('用法：node scripts/agent-bridge.mjs <info|list-cases|list-rules|check-case|print-prompt|review-project> [参数]');
    process.exitCode = 1;
  } else if (!commands[command]) {
    throw new Error(`未知命令：${command}`);
  } else {
    const result = await commands[command]();
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result?.exitCode ?? 0;
  }
} catch (error) {
  console.error(error.message);
  console.log(JSON.stringify({ ok: false, error: error.message }, null, 2));
  process.exitCode = 1;
}
