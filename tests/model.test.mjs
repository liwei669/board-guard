import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditNetlist, normalizeNetlist } from '../src/audit.mjs';
import { buildModelRequest } from '../src/model/prompt.mjs';
import { validateModelOutput } from '../src/model/validate.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const netlistText = read('samples/case-01/input.netlist.json');
const config = JSON.parse(read('samples/case-01/config.json'));
const report = auditNetlist(netlistText, config);
const netlist = normalizeNetlist(netlistText);

const answer = {
  summary: 'I2C 上拉接到了 5 V，超过 3.3 V 器件的输入上限。',
  items: [{
    findingId: 'F1',
    explanation: 'R1 把 I2C_SDA 拉向 5 V，而 U1 在 3.3 V 供电下的高电平输入上限是 VDD+0.3 V。',
    rootCause: '上拉电源选错，沿用了 5 V 网络。',
    fix: { action: 'reconnect', component: 'R1', pin: '1', fromNet: '5V', toNet: '3V3', value: null, note: '把上拉改接到 3.3 V。' },
    confidence: 'high',
    evidenceRefs: ['F1'],
  }],
  limitations: ['只覆盖这一条上拉支路。'],
};

test('a model answer that stays inside the audit is accepted', () => {
  const { errors, data } = validateModelOutput(JSON.stringify(answer), { report, netlist });
  assert.deepEqual(errors, []);
  assert.equal(data.items[0].findingId, 'F1');
});

test('the validator rejects invented components and nets', () => {
  const badPart = structuredClone(answer);
  badPart.items[0].fix.component = 'R99';
  assert.ok(validateModelOutput(badPart, { report, netlist }).errors.some(message => /not on this board/.test(message)));

  const badNet = structuredClone(answer);
  badNet.items[0].fix.toNet = 'VCC_FAKE';
  assert.ok(validateModelOutput(badNet, { report, netlist }).errors.some(message => /not a net/.test(message)));
});

test('解释层不能篡改带单位电压或用已有的别处网络冒充 fromNet', () => {
  const badVoltage = structuredClone(answer); badVoltage.items[0].explanation = '实际输入为 9 V。';
  assert.ok(validateModelOutput(badVoltage, { report, netlist }).errors.some(message => /voltage/.test(message)));
  const wrongFrom = structuredClone(answer); wrongFrom.items[0].fix.fromNet = 'I2C_SDA';
  assert.ok(validateModelOutput(wrongFrom, { report, netlist }).errors.some(message => /actual pin/.test(message)));
});

test('the validator requires every finding to be explained exactly once', () => {
  const missing = structuredClone(answer);
  missing.items = [];
  assert.ok(validateModelOutput(missing, { report, netlist }).errors.some(message => /has no explanation/.test(message)));

  const extra = structuredClone(answer);
  extra.items.push({ ...structuredClone(answer.items[0]), findingId: 'F9' });
  assert.ok(validateModelOutput(extra, { report, netlist }).errors.some(message => /not a finding/.test(message)));
});

test('the prompt carries audit facts and no local filesystem paths', () => {
  const { messages, payload } = buildModelRequest({ report, netlist, caseId: 'case-01', config });
  assert.equal(messages.length, 2);
  assert.equal(payload.audit.findings[0].rule, 'PULLUP_RAIL_TOO_HIGH');
  assert.ok(payload.components.some(component => component.designator === 'R1'));
  assert.ok(payload.components.find(component => component.designator === 'R1').pins.some(pin => pin.net === '5V'));
  assert.ok(!JSON.stringify(messages).includes('C:\\'));
  assert.ok(!JSON.stringify(messages).includes('D:\\'));
});

import { callDoubao, doubaoConfig } from '../src/model/doubao.mjs';

test('the Doubao client posts to the Ark chat-completions endpoint', async () => {
  let seen;
  const fakeFetch = async (url, options) => {
    seen = { url, options };
    return new Response(JSON.stringify({ model: 'doubao-test', choices: [{ message: { content: '{"ok":true}' } }], usage: { total_tokens: 3 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await callDoubao({ messages: [{ role: 'user', content: 'hi' }], model: 'doubao-test', apiKey: 'secret', baseUrl: 'https://ark.example/api/v3/', fetchImpl: fakeFetch });
  assert.equal(seen.url, 'https://ark.example/api/v3/chat/completions');
  assert.equal(seen.options.headers.Authorization, 'Bearer secret');
  assert.equal(JSON.parse(seen.options.body).model, 'doubao-test');
  assert.equal(result.content, '{"ok":true}');
  assert.equal(result.usage.total_tokens, 3);
});

test('the Doubao client refuses to run without a key or model', async () => {
  await assert.rejects(() => callDoubao({ messages: [], model: 'm', apiKey: '' }), /ARK_API_KEY/);
  await assert.rejects(() => callDoubao({ messages: [], model: '', apiKey: 'k' }), /DOUBAO_MODEL/);
});

test('the client can disable hidden reasoning for OpenAI-compatible thinking models', async () => {
  let body;
  const fakeFetch = async (url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await callDoubao({ messages: [], model: 'thinking-model', apiKey: 'k', disableThinking: true, fetchImpl: fakeFetch });
  assert.equal(body.enable_thinking, false);
  assert.equal(body.max_tokens, 2000);
});

test('thinking and token budget are opt-in environment settings', () => {
  const off = doubaoConfig({ ARK_API_KEY: 'k', DOUBAO_MODEL: 'm' });
  assert.equal(off.disableThinking, false);
  assert.equal(off.maxTokens, 2000);
  const on = doubaoConfig({ ARK_API_KEY: 'k', DOUBAO_MODEL: 'm', ARK_DISABLE_THINKING: 'true', ARK_MAX_TOKENS: '4096' });
  assert.equal(on.disableThinking, true);
  assert.equal(on.maxTokens, 4096);
});
