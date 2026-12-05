#!/usr/bin/env node
// Minimal MCP stdio server for BoardGuard.
//
// It intentionally has no SDK dependency: the project stays install-free.
// Transport: newline-delimited JSON-RPC 2.0 over stdin/stdout.
// All diagnostics go to stderr; stdout is reserved for protocol messages.

import { createInterface } from 'node:readline';
import { TOOLS, callTool, info } from '../src/agent-tools.mjs';

const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const DEFAULT_PROTOCOL = '2025-06-18';
const SERVER_INFO = { name: 'boardguard', version: info().version };

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handle(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    if (Object.prototype.hasOwnProperty.call(message ?? {}, 'id')) {
      replyError(message.id, -32600, 'Invalid Request');
    }
    return;
  }

  const { id, method, params = {} } = message;
  const hasId = Object.prototype.hasOwnProperty.call(message, 'id');

  switch (method) {
    case 'initialize': {
      const requested = String(params?.protocolVersion ?? '');
      const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : DEFAULT_PROTOCOL;
      if (hasId) {
        reply(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            '使用 boardguard_start_diagnosis 加载工程，再用 boardguard_diagnosis_query 查器件、追网络、取手册依据、verify_constraint 核实疑点。允许提出规则之外的候选；只有工具核验证据才能确认。所有工具只读，没有 apply。旧工具保留兼容。',
        });
      }
      return;
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return;
    case 'ping':
      if (hasId) reply(id, {});
      return;
    case 'shutdown':
      if (hasId) reply(id, null);
      return;
    case 'exit':
      process.exit(0);
      return;
    case 'tools/list':
      if (hasId) reply(id, { tools: TOOLS });
      return;
    case 'tools/call': {
      if (!hasId) return;
      const name = params?.name;
      const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      if (typeof name !== 'string' || !name) {
        replyError(id, -32602, 'tools/call 需要 name');
        return;
      }
      try {
        const result = await callTool(name, args);
        reply(id, {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          isError: false,
        });
      } catch (error) {
        reply(id, {
          content: [{ type: 'text', text: error.message }],
          isError: true,
        });
      }
      return;
    }
    case 'resources/list':
      if (hasId) reply(id, { resources: [] });
      return;
    case 'prompts/list':
      if (hasId) reply(id, { prompts: [] });
      return;
    case 'logging/setLevel':
      if (hasId) reply(id, {});
      return;
    default:
      if (hasId) replyError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  if (Buffer.byteLength(line, 'utf8') > 2 * 1024 * 1024) { replyError(null, -32600, 'Request exceeds 2 MiB'); return; }
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    replyError(null, -32700, 'Parse error');
    return;
  }
  handle(message).catch(error => {
    process.stderr.write(`boardguard-mcp: ${error.stack || error.message}\n`);
    if (Object.prototype.hasOwnProperty.call(message ?? {}, 'id')) {
      replyError(message.id, -32603, error.message);
    }
  });
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
