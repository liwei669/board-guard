import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DiagnosisSession } from '../src/diagnosis-session.mjs';
import { investigate, chatCompletionClient, validateInvestigationFinal } from '../src/investigation.mjs';
const input = JSON.parse(readFileSync(new URL('../docs/demo/before.netlist.json', import.meta.url), 'utf8'));
const config = JSON.parse(readFileSync(new URL('../configs/demo.config.json', import.meta.url), 'utf8'));
const make = () => new DiagnosisSession(input, { config });
const tools = calls => ({ tool_calls: calls.map(([name, args], i) => ({ id: `c${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
const done = ids => ({ content: JSON.stringify({ summary: '核对输入支路与手册范围', confirmedEvidenceIds: ids, candidates: [], limitations: ['未做实物测量'] }) });

test('模型自主选择查询及核验，最终只引用真实违反约束的证据', async () => {
  const session = make(); let round = 0;
  const result = await investigate(session, { complete: async ({ messages }) => {
    round++;
    if (round === 1) return tools([['inspect_net', { net: 'I2C_SDA' }], ['datasheet_evidence', { component: 'U1' }]]);
    if (round === 2) return tools([['verify_constraint', { kind: 'input-limit', component: 'U1', pin: '18' }]]);
    const proof = JSON.parse(messages.at(-1).content);
    return done([proof.id]);
  } });
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.verificationCalls, 1);
  assert.equal(result.report.findings[0].verdict, 'VIOLATED');
  assert.equal(result.final.confirmedEvidenceIds[0], result.report.findings[0].id);
});

test('虚构证据不能升级成已确认，预算耗尽明确保留未完成', async () => {
  const result = await investigate(make(), { maxRounds: 2, complete: async () => done(['E-fabricated']) });
  assert.equal(result.status, 'BUDGET_EXHAUSTED');
  assert.equal(result.completed, false);
  assert.ok(result.events.some(event => event.type === 'final-rejected'));
});

test('模型请求 shell 或修改阈值只能得到工具错误', async () => {
  let round = 0;
  const result = await investigate(make(), { maxRounds: 2, complete: async () => ++round === 1
    ? tools([['exec', { code: 'process.exit()' }], ['verify_constraint', { kind: 'input-limit', component: 'U1', pin: '18', limit: 100 }]])
    : done([]) });
  assert.equal(result.completed, false);
  assert.equal(result.verificationCalls, 0);
  assert.equal(result.events.filter(e => e.type === 'tool-error').length, 2);
});

test('模型故障不丢失本地证据，也不冒称模型完成', async () => {
  const result = await investigate(make(), { complete: async () => { throw new Error('unavailable'); } });
  assert.equal(result.status, 'MODEL_ERROR');
  assert.ok(result.report.findings.length > 0);
});

test('取消请求和工具预算有明确边界', async () => {
  const controller = new AbortController(); controller.abort();
  const cancelled = await investigate(make(), { signal: controller.signal, complete: async () => { throw new Error('不得调用'); } });
  assert.equal(cancelled.status, 'CANCELLED');
  const budget = await investigate(make(), { maxToolCalls: 1, complete: async () => tools([['inventory', {}], ['inventory', {}]]) });
  assert.equal(budget.toolCalls, 0);
  assert.equal(budget.status, 'BUDGET_EXHAUSTED');
});

test('候选只能引用板上器件且必须说明缺少什么证据', () => {
  const errors = validateInvestigationFinal({ summary: '候选', confirmedEvidenceIds: [], candidates: [{ component: 'U404', reason: '疑似' }], limitations: [] }, make());
  assert.ok(errors.length >= 2);
});

test('兼容端点正确传递工具协议，不把密钥写入模型消息', async () => {
  const client = chatCompletionClient({ apiKey: 'unit-only-secret', model: 'mock', baseUrl: 'http://localhost/v1' }, {
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(url.pathname, '/v1/chat/completions');
      assert.ok(body.tools.length > 0);
      assert.ok(!options.body.includes('unit-only-secret'));
      return new Response(JSON.stringify({ model: 'mock', choices: [{ message: done([]) }] }), { status: 200, headers: { 'x-request-id': 'mock-request' } });
    },
  });
  const result = await investigate(make(), { maxRounds: 1, complete: client });
  assert.equal(result.events[0].requestId, 'mock-request');
});

test('明文远程端点拒绝发送凭据，HTTP 错误正文不进入报告', async () => {
  assert.throws(() => chatCompletionClient({ apiKey: 'unit-secret', model: 'mock', baseUrl: 'http://example.com' }), /HTTPS/);
  const client = chatCompletionClient({ apiKey: 'unit-secret', model: 'mock', baseUrl: 'https://example.com' }, {
    fetchImpl: async () => ({ ok: false, status: 401, text: async () => 'unit-secret' }),
  });
  await assert.rejects(client({ messages: [], tools: [] }), error => !error.message.includes('unit-secret') && /401/.test(error.message));
});

test('非 JSON 响应不回显正文，已尝试的外部请求不能伪装为本地执行', async () => {
  const client = chatCompletionClient({ apiKey: 'unit-secret', model: 'mock', baseUrl: 'https://example.com' }, {
    fetchImpl: async () => new Response('SERVER-ECHO-SECRET', { status: 200 }),
  });
  const result = await investigate(make(), { complete: client });
  assert.equal(result.status, 'MODEL_ERROR'); assert.equal(result.requestsAttempted, 1);
  assert.ok(!JSON.stringify(result.events).includes('SERVER-ECHO-SECRET'));
  assert.throws(() => chatCompletionClient({ apiKey: 'x', model: 'm', baseUrl: 'https://user:secret@example.com' }), /URL/);
});
