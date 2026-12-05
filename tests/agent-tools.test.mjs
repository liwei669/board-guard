import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { callTool, listCases } from '../src/agent-tools.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('agent tools expose the fixed case set', async () => {
  const result = listCases();
  // case-01…04 是最初的拟合案例；case-06…08 是外部独立交付并过了整板可信门的案例。
  // case-05 有 REPAIR_REQUIRES_REVIEW，case-09/10 属 PCB 侧，只登记在定位命中门里。
  assert.equal(result.count, 7);
  assert.deepEqual(result.cases.map(item => item.caseId),
    ['case-01', 'case-02', 'case-03', 'case-04', 'case-06', 'case-07', 'case-08']);
});

test('agent tools can run a deterministic case without a model', async () => {
  const result = await callTool('boardguard_check_case', { caseId: 'case-01' });
  assert.equal(result.status, 'PASSED');
  assert.equal(result.exitCode, 0);
});

test('agent tools can print a model prompt without calling a model', async () => {
  const result = await callTool('boardguard_print_prompt', { caseId: 'case-01' });
  assert.equal(result.caseId, 'case-01');
  assert.equal(result.messages.length, 2);
  assert.ok(result.messages[0].content.includes('BoardGuard'));
  assert.ok(!JSON.stringify(result.messages).includes('D:\\'));
});

test('MCP stdio server initializes, lists tools, and calls one', async () => {
  const child = spawn(process.execPath, ['scripts/mcp-server.mjs'], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const pending = new Map();
  let nextId = 1;
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (message.id && pending.has(message.id)) {
      const { resolve } = pending.get(message.id);
      pending.delete(message.id);
      resolve(message);
    }
  });

  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`MCP request timeout: ${method}; stderr=${stderr.slice(0, 500)}`));
    }, 10000).unref();
  });

  try {
    const init = await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'boardguard-test', version: '0.0.0' },
    });
    assert.equal(init.result.protocolVersion, '2024-11-05');
    assert.equal(init.result.serverInfo.name, 'boardguard');

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const listed = await request('tools/list');
    assert.ok(listed.result.tools.some(tool => tool.name === 'boardguard_check_case'));
    assert.ok(listed.result.tools.some(tool => tool.name === 'boardguard_print_prompt'));

    const called = await request('tools/call', {
      name: 'boardguard_list_cases',
      arguments: {},
    });
    assert.equal(called.result.isError, false);
    const parsed = JSON.parse(called.result.content[0].text);
    assert.equal(parsed.count, 7);

    const checked = await request('tools/call', {
      name: 'boardguard_check_case',
      arguments: { caseId: 'case-01' },
    });
    assert.equal(checked.result.isError, false);
    const checkedResult = JSON.parse(checked.result.content[0].text);
    assert.equal(checkedResult.status, 'PASSED');
    const folder = mkdtempSync(join(tmpdir(), 'boardguard-mcp-'));
    try {
      const opened = await request('tools/call', { name: 'boardguard_start_diagnosis', arguments: {
        input: join(root, 'docs/demo/before.netlist.json'), config: join(root, 'configs/demo.config.json'), outputDir: join(folder, 'run') } });
      assert.equal(opened.result.isError, false);
      const { sessionId } = JSON.parse(opened.result.content[0].text);
      const query = await request('tools/call', { name: 'boardguard_diagnosis_query', arguments: {
        sessionId, tool: 'verify_constraint', arguments: { kind: 'input-limit', component: 'U1', pin: '18' } } });
      assert.equal(JSON.parse(query.result.content[0].text).verdict, 'VIOLATED');
      const invalid = await request('tools/call', { name: 'boardguard_diagnosis_query', arguments: { sessionId, tool: 'write_file', arguments: {} } });
      assert.equal(invalid.result.isError, true);
      assert.ok(listed.result.tools.every(tool => !/apply|write/i.test(tool.name)));
      const closed = await request('tools/call', { name: 'boardguard_close_diagnosis', arguments: { sessionId } });
      assert.equal(JSON.parse(closed.result.content[0].text).closed, true);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  } finally {
    child.stdin.end();
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
  }
});
