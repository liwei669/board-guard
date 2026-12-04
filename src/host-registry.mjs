// 宿主层登记表 + DSH 配置片段生成。
//
// 纯函数、无 IO、无依赖：这些内容要能被 CLT 之外的东西复算（测试、文档、宿主检查脚本），
// 所以拼装逻辑放在这里，脚本只负责跑命令。
//
// 口径：这里登记的是 **Agent 宿主 / 框架**，不是模型厂商。宿主负责规划、调用工具、执行命令；
// 模型厂商仍按 docs/兼容性验证.md 单独计数。接上 WorkBuddy / DSH 不等于多一家厂商。

/** 宿主状态取值：verified=宿主进程真的调通了工具；config-only=配置已装配但没跑完整调用；unverified=未实测。 */
export const HOST_STATUS = Object.freeze({
  VERIFIED: 'verified',
  CONFIG_ONLY: 'config-only',
  UNVERIFIED: 'unverified',
});

/** 接入通道：mcp-stdio=宿主通过 MCP 客户端拉起 scripts/mcp-server.mjs；cli-json=宿主执行 agent-bridge 并解析 JSON。 */
export const HOST_TRANSPORTS = Object.freeze(['mcp-stdio', 'cli-json']);

export const HOSTS = Object.freeze([
  {
    id: 'dsh',
    name: 'DeepSeek Harness (DSH)',
    version: '0.2.1-rc.2',
    transports: ['mcp-stdio', 'cli-json'],
    status: HOST_STATUS.VERIFIED,
    verifiedAt: '2026-12-04',
    evidence: 'hosts/dsh/README.md',
    note: 'headless 会话里由 @deepseek-ai/dsh-mcp-client 拉起 boardguard MCP，模型调用 mcp__boardguard__boardguard_check_case 返回 PASSED；原始事件在 ~/.dsh/sessions/--D-board-guard--/',
  },
  {
    id: 'qoderwork',
    name: 'QoderWork',
    transports: ['mcp-stdio', 'cli-json'],
    status: HOST_STATUS.UNVERIFIED,
    note: '本机未安装 / 无账号，协议层已由 MCP Inspector 与 DSH 覆盖，宿主层待实测',
  },
  {
    id: 'trae',
    name: 'Trae',
    transports: ['mcp-stdio', 'cli-json'],
    status: HOST_STATUS.UNVERIFIED,
    note: '本机未安装 / 无账号，宿主层待实测',
  },
  {
    id: 'codex',
    name: 'Codex',
    transports: ['mcp-stdio', 'cli-json'],
    status: HOST_STATUS.UNVERIFIED,
    note: '本机 PATH 上没有 codex CLI，仅有桌面版宿主；宿主层待实测',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    transports: ['mcp-stdio', 'cli-json'],
    status: HOST_STATUS.UNVERIFIED,
    note: '本机未安装，宿主层待实测',
  },
  {
    id: 'google-antigravity',
    name: 'Google Antigravity',
    transports: ['mcp-stdio', 'cli-json'],
    status: HOST_STATUS.UNVERIFIED,
    note: '本机未安装，宿主层待实测',
  },
  {
    id: 'workbuddy',
    name: 'WorkBuddy',
    transports: ['mcp-stdio', 'cli-json'],
    status: HOST_STATUS.UNVERIFIED,
    note: '本机未安装 / 未登录，宿主层待实测；宿主内置模型厂商单独登记',
  },
  {
    id: 'oss-framework',
    name: '自研 / 开源 Agent 框架',
    transports: ['cli-json', 'mcp-stdio'],
    status: HOST_STATUS.UNVERIFIED,
    note: '任何能执行 shell 的框架都可用 CLI JSON 兜底，已由 agent-bridge 自测覆盖，宿主层待逐框架登记',
  },
]);

export function hostById(id) {
  return HOSTS.find(host => host.id === id) ?? null;
}

/** MCP 工具在宿主里的暴露名。DSH 的 dsh-mcp-client 用 mcp__<serverName>__<toolName>。 */
export function hostToolName(serverName, toolName) {
  return `mcp__${serverName}__${toolName}`;
}

/**
 * 生成 DSH（DeepSeek Harness）profile patch 片段：把 BoardGuard 以 MCP stdio 挂进宿主。
 * 用法：dsh --profile <name> --patch <本文件> "<prompt>"，或把这一块并进 profile 的 cordis.patch.yml。
 */
export function renderDshMcpPatch(options = {}) {
  const {
    serverName = 'boardguard',
    command = 'node',
    entry = 'scripts/mcp-server.mjs',
    cwd = 'C:/BoardGuard',
    toolCallTimeoutMs = 180000,
  } = options;
  const entryPath = `${cwd.replace(/\/+$/, '')}/${entry}`;
  return [
    '# 把 BoardGuard 以 MCP stdio 方式挂进 DSH（DeepSeek Harness）。',
    '# 用法：dsh --profile headless --patch hosts/dsh/dsh-mcp-patch.yml --dump-config',
    '# 或把这一块并进 profile 的 cordis.patch.yml（GUI 需重启 DSH 生效）。',
    '- insert:',
    '    - id: mcp-boardguard',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    `        serverName: ${serverName}`,
    '        transport: stdio',
    `        command: ${command}`,
    '        args:',
    `          - '${entryPath}'`,
    `        cwd: '${cwd}'`,
    `        toolCallTimeoutMs: ${toolCallTimeoutMs}`,
    '        failOnStartupError: false',
    '',
  ].join('\n');
}

/**
 * 从 `dsh --dump-config` 的组合结果里解析出 MCP 客户端条目。
 * dump 是 YAML 风格的树，这里只认识 dsh-mcp-client 需要的几个字段，避免引入 YAML 依赖。
 */
export function parseDshComposedConfig(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const servers = [];
  let current = null;
  for (const line of lines) {
    const idMatch = /^- id:\s*(\S+)\s*$/.exec(line);
    if (idMatch) {
      if (current) servers.push(current);
      current = { id: idMatch[1], name: null, serverName: null, transport: null, command: null, args: [], cwd: null };
      continue;
    }
    if (!current) continue;
    const nameMatch = /^\s+name:\s*'?([^']+)'?\s*$/.exec(line);
    if (nameMatch && !current.name) {
      current.name = nameMatch[1].trim();
      continue;
    }
    const fieldMatch = /^\s+(serverName|transport|command|cwd|toolCallTimeoutMs):\s*(.+?)\s*$/.exec(line);
    if (fieldMatch) {
      const [, key, rawValue] = fieldMatch;
      current[key] = rawValue.replace(/^'(.*)'$/, '$1');
      continue;
    }
    const argMatch = /^\s+-\s+(.+?)\s*$/.exec(line);
    if (argMatch && current.args) current.args.push(argMatch[1].replace(/^'(.*)'$/, '$1'));
  }
  if (current) servers.push(current);
  return servers.filter(entry => entry.name === '@deepseek-ai/dsh-mcp-client');
}