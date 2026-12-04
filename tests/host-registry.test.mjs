import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HOSTS,
  HOST_STATUS,
  HOST_TRANSPORTS,
  hostById,
  hostToolName,
  parseDshComposedConfig,
  renderDshMcpPatch,
} from '../src/host-registry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

test('宿主登记表字段齐全、id 唯一、状态取值合法', () => {
  assert.ok(HOSTS.length >= 8, '至少登记 8 家宿主（DSH + 7 家待测）');
  const ids = HOSTS.map(host => host.id);
  assert.equal(new Set(ids).size, ids.length, 'id 必须唯一');
  const allowed = new Set(Object.values(HOST_STATUS));
  for (const host of HOSTS) {
    assert.ok(host.id && host.name, `${host.id} 缺少 id/name`);
    assert.ok(Array.isArray(host.transports) && host.transports.length > 0, `${host.id} 缺少接入通道`);
    for (const transport of host.transports) {
      assert.ok(HOST_TRANSPORTS.includes(transport), `${host.id} 出现未知通道 ${transport}`);
    }
    assert.ok(allowed.has(host.status), `${host.id} 状态非法: ${host.status}`);
    if (host.status === HOST_STATUS.VERIFIED) {
      assert.ok(host.verifiedAt, `${host.id} 标了 verified 就必须有 verifiedAt`);
      assert.ok(host.evidence, `${host.id} 标了 verified 就必须有 evidence`);
    }
  }
});

test('DSH 已实测，且证据文件真的存在', () => {
  const dsh = hostById('dsh');
  assert.ok(dsh, 'DSH 必须登记');
  assert.equal(dsh.status, HOST_STATUS.VERIFIED);
  assert.ok(dsh.transports.includes('mcp-stdio'));
  const evidence = path.join(ROOT, dsh.evidence);
  assert.ok(fs.existsSync(evidence), `证据文件不存在: ${dsh.evidence}`);
});

test('未实测的宿主不能写成通过', () => {
  const others = HOSTS.filter(host => host.id !== 'dsh');
  for (const host of others) {
    assert.equal(host.status, HOST_STATUS.UNVERIFIED, `${host.id} 没有实测证据就不能标记通过`);
  }
});

test('hostToolName 按 mcp__<server>__<tool> 生成', () => {
  assert.equal(hostToolName('boardguard', 'boardguard_check_case'), 'mcp__boardguard__boardguard_check_case');
});

test('renderDshMcpPatch 生成 dsh-mcp-client 条目', () => {
  const text = renderDshMcpPatch({ cwd: 'C:/BoardGuard' });
  assert.match(text, /- insert:/);
  assert.match(text, /- id: mcp-boardguard/);
  assert.match(text, /name: "@deepseek-ai\/dsh-mcp-client"/);
  assert.match(text, /serverName: boardguard/);
  assert.match(text, /transport: stdio/);
  assert.match(text, /command: node/);
  assert.match(text, /- 'D:\/board-guard\/scripts\/mcp-server\.mjs'/);
  assert.match(text, /cwd: 'D:\/board-guard'/);
  assert.match(text, /failOnStartupError: false/);
  assert.doesNotMatch(text, /\/\/scripts/, '不能拼出双斜杠');
});

test('仓库里的 dsh-mcp-patch.yml 必须与生成器一致（防手改漂移）', () => {
  const repoPatch = fs.readFileSync(path.join(ROOT, 'hosts/dsh/dsh-mcp-patch.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(repoPatch.trim(), renderDshMcpPatch({ cwd: 'C:/BoardGuard' }).trim());
});

test('parseDshComposedConfig 能认出 dsh --dump-config 里的 MCP 条目', () => {
  const dump = [
    '- id: commands',
    "  name: '@deepseek-ai/dsh-commands'",
    '- id: mcp-boardguard',
    "  name: '@deepseek-ai/dsh-mcp-client'",
    '  config:',
    '    serverName: boardguard',
    '    transport: stdio',
    '    command: node',
    '    args:',
    '      - C:/BoardGuard/scripts/mcp-server.mjs',
    '    cwd: C:/BoardGuard',
    '    toolCallTimeoutMs: 180000',
    '    failOnStartupError: false',
    '- id: mcp-cloudbase',
    "  name: '@deepseek-ai/dsh-mcp-client'",
    '  config:',
    '    serverName: cloudbase',
    '    transport: stdio',
    '    command: D:/npx.cmd',
    '',
  ].join('\n');
  const servers = parseDshComposedConfig(dump);
  assert.equal(servers.length, 2);
  const boardguard = servers.find(server => server.serverName === 'boardguard');
  assert.ok(boardguard, '必须解析到 boardguard');
  assert.equal(boardguard.command, 'node');
  assert.deepEqual(boardguard.args, ['C:/BoardGuard/scripts/mcp-server.mjs']);
  assert.equal(boardguard.cwd, 'C:/BoardGuard');
  assert.equal(boardguard.transport, 'stdio');
});

test('parseDshComposedConfig 忽略非 MCP 插件', () => {
  const dump = [
    '- id: llm-deepseek',
    "  name: '@deepseek-ai/dsh-llm-deepseek-api-key'",
    '  config:',
    '    models: []',
    '',
  ].join('\n');
  assert.deepEqual(parseDshComposedConfig(dump), []);
});