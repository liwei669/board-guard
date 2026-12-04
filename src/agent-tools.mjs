// Agent-facing tools shared by the CLI bridge and the MCP server.
//
// The point is to expose one stable contract to every agent host instead of
// writing a separate adapter per host. Hosts that can run a command use
// scripts/agent-bridge.mjs; hosts that speak MCP use scripts/mcp-server.mjs.

import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { SUPPORTED_RULES } from './audit.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const CASE_ID_PATTERN = /^case-\d{2}$/;

const MAX_BUFFER = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT = 120000;
const PROJECT_TIMEOUT = 300000;

function runNode(args, { timeout = DEFAULT_TIMEOUT } = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
  });
  if (result.error) throw new Error(`无法执行 node ${args.join(' ')}：${result.error.message}`);
  if (result.status === null) throw new Error(`node ${args.join(' ')} 超时`);
  return result;
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} 没有返回可解析的 JSON：${String(text).slice(0, 500)}`);
  }
}

export function listCases() {
  const cases = readdirSync(resolve(ROOT, 'tests/cases'))
    .filter(name => /^case-\d{2}\.json$/.test(name))
    .sort()
    .map(name => {
      const manifest = JSON.parse(readFileSync(resolve(ROOT, 'tests/cases', name), 'utf8'));
      return {
        caseId: manifest.id,
        title: manifest.title,
        input: manifest.input,
        config: manifest.config,
        expected: manifest.expected,
      };
    });
  return { count: cases.length, cases };
}

export function checkCase(caseId) {
  if (!CASE_ID_PATTERN.test(String(caseId ?? ''))) {
    throw new Error('caseId 必须是 case-01 这样的格式');
  }
  const result = runNode(['scripts/check-case.mjs', caseId]);
  if (result.status !== 0 && result.status !== 2) {
    throw new Error(result.stderr.trim() || `check-case 退出码 ${result.status}`);
  }
  return { exitCode: result.status, ...parseJson(result.stdout, 'check-case') };
}

export function printPrompt(caseId) {
  if (!CASE_ID_PATTERN.test(String(caseId ?? ''))) {
    throw new Error('caseId 必须是 case-01 这样的格式');
  }
  const result = runNode(['scripts/model-review.mjs', caseId, '--print-prompt']);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `model-review 退出码 ${result.status}`);
  }
  return parseJson(result.stdout, 'model-review --print-prompt');
}

export function reviewProject(project, config, outputDir = 'out/agent-review') {
  if (!project || !config) throw new Error('project 和 config 必填');
  const result = runNode(
    ['scripts/review-project.mjs', project, config, outputDir],
    { timeout: PROJECT_TIMEOUT },
  );
  if (![0, 2, 3].includes(result.status)) {
    throw new Error(result.stderr.trim() || `review-project 退出码 ${result.status}`);
  }
  return { exitCode: result.status, ...parseJson(result.stdout, 'review-project') };
}

export function listRules() {
  return { count: SUPPORTED_RULES.length, rules: SUPPORTED_RULES };
}

export function info() {
  const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
  return {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    cases: listCases().count,
    rules: SUPPORTED_RULES.length,
    transport: ['cli-json', 'mcp-stdio'],
  };
}

export const TOOLS = [
  {
    name: 'boardguard_info',
    description: '返回 BoardGuard 版本、案例数、规则数和支持的接入方式。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'boardguard_list_cases',
    description: `列出仓库内的固定测试案例（tests/cases 下当前 ${listCases().count} 个）。`,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'boardguard_list_rules',
    description: `列出 BoardGuard 当前支持的 ${SUPPORTED_RULES.length} 条确定性审查规则。`,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'boardguard_check_case',
    description: '对指定固定案例运行确定性审查，并与 tests/expected 比对；不调用模型。',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string', pattern: '^case-\\d{2}$', description: '例如 case-01' },
      },
      required: ['caseId'],
      additionalProperties: false,
    },
  },
  {
    name: 'boardguard_print_prompt',
    description: '生成指定案例的模型提示词和 request.json，供 Agent 宿主自行调用模型；不直接调用模型 API。',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string', pattern: '^case-\\d{2}$', description: '例如 case-01' },
      },
      required: ['caseId'],
      additionalProperties: false,
    },
  },
  {
    name: 'boardguard_review_project',
    description: '对真实 .eprj3 工程执行打开、导网表、真实 DRC 和确定性审查；需要本机安装嘉立创EDA专业版。',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: '.eprj3 工程的绝对路径或相对仓库根目录的路径' },
        config: { type: 'string', description: '审查配置 JSON 路径' },
        outputDir: { type: 'string', description: '输出目录，默认 out/agent-review' },
      },
      required: ['project', 'config'],
      additionalProperties: false,
    },
  },
];

export async function callTool(name, args = {}) {
  switch (name) {
    case 'boardguard_info':
      return info();
    case 'boardguard_list_cases':
      return listCases();
    case 'boardguard_list_rules':
      return listRules();
    case 'boardguard_check_case':
      return checkCase(args.caseId);
    case 'boardguard_print_prompt':
      return printPrompt(args.caseId);
    case 'boardguard_review_project':
      return reviewProject(args.project, args.config, args.outputDir);
    default:
      throw new Error(`未知工具：${name}`);
  }
}
