import test from 'node:test';
import assert from 'node:assert/strict';

import { createServer } from 'node:http';

import { callDoubao } from '../src/model/doubao.mjs';
import {
  PROVIDERS,
  describeProviders,
  maskSecret,
  providerById,
  providerIds,
  providerReadiness,
  resolveProvider,
  setupHint,
} from '../src/model/providers.mjs';

test('厂商登记表字段齐全、id 唯一', () => {
  assert.ok(PROVIDERS.length >= 5, '至少登记 5 个接入端点');
  const ids = PROVIDERS.map(profile => profile.id);
  assert.equal(new Set(ids).size, ids.length, 'id 必须唯一');
  for (const profile of PROVIDERS) {
    assert.ok(profile.id && profile.name, `${profile.id} 缺少 id/name`);
    assert.ok(profile.apiKeyEnv, `${profile.id} 必须声明 key 环境变量`);
    assert.equal(typeof profile.countsAsVendor, 'boolean', `${profile.id} 必须声明是否计厂商数`);
    assert.ok(profile.docs, `${profile.id} 必须指向接入文档`);
    assert.ok(providerById(profile.id));
  }
});

test('只有真厂商计厂商数，中转站与自定义端点不计', () => {
  assert.equal(providerById('doubao').countsAsVendor, true);
  assert.equal(providerById('deepseek').countsAsVendor, true);
  assert.equal(providerById('openai').countsAsVendor, true);
  assert.equal(providerById('relay').countsAsVendor, false);
  assert.equal(providerById('custom').countsAsVendor, false);
});

test('豆包用 ARK_* 历史变量名也能解析（向后兼容）', () => {
  const settings = resolveProvider('doubao', { ARK_API_KEY: 'sk-test-1234', DOUBAO_MODEL: 'doubao-x' });
  assert.equal(settings.configured, true);
  assert.deepEqual(settings.missing, []);
  assert.equal(settings.model, 'doubao-x');
  assert.equal(settings.baseUrl, 'https://ark.cn-beijing.volces.com/api/v3');
  assert.equal(settings.baseUrlSource, '默认值');
});

test('缺 key/端点/模型时逐项列出缺什么，不替用户猜', () => {
  const settings = resolveProvider('openai', {});
  assert.equal(settings.configured, false);
  assert.deepEqual(settings.missing, ['OPENAI_API_KEY', 'OPENAI_MODEL']);
  assert.equal(settings.baseUrl, 'https://api.openai.com/v1');
  assert.equal(settings.model, '');
});

test('中转站必须显式给端点与模型', () => {
  const empty = resolveProvider('relay', { RELAY_API_KEY: 'k' });
  assert.equal(empty.configured, false);
  assert.deepEqual(empty.missing, ['RELAY_BASE_URL', 'RELAY_MODEL']);

  const ready = resolveProvider('relay', {
    RELAY_API_KEY: 'k',
    RELAY_BASE_URL: 'https://relay.example.invalid/v1/',
    RELAY_MODEL: 'gpt-6.1-sol',
  });
  assert.equal(ready.configured, true);
  assert.equal(ready.baseUrl, 'https://relay.example.invalid/v1', '末尾斜杠要被去掉');
});

test('显式 overrides 优先于环境变量与默认值', () => {
  const settings = resolveProvider('deepseek', { DEEPSEEK_API_KEY: 'k', DEEPSEEK_MODEL: 'env-model' }, {
    model: 'cli-model',
    baseUrl: 'https://example.com/v1/',
  });
  assert.equal(settings.model, 'cli-model');
  assert.equal(settings.modelSource, '--model');
  assert.equal(settings.baseUrl, 'https://example.com/v1');
  assert.equal(settings.baseUrlSource, '--base-url');
});

test('未知 provider 报错时列出可用项', () => {
  assert.throws(() => resolveProvider('gpt-unknown', {}), /未知 provider: gpt-unknown.*doubao/s);
});

test('key 只以脱敏形式出现在报告里', () => {
  assert.equal(maskSecret(''), '<未设置>');
  assert.equal(maskSecret('short'), '*****');
  assert.equal(maskSecret('sk-1234567890abcd'), 'sk-1…abcd');
  const settings = resolveProvider('doubao', { ARK_API_KEY: 'sk-1234567890abcd', DOUBAO_MODEL: 'm' });
  assert.equal(settings.keyMasked, 'sk-1…abcd');
  // 对外展示（--list-providers / model-check）都先剥掉 apiKey 字段，只留脱敏值
  const display = describeProviders({ ARK_API_KEY: 'sk-1234567890abcd', DOUBAO_MODEL: 'm' })
    .map(({ apiKey, ...rest }) => rest);
  assert.ok(!JSON.stringify(display).includes('sk-1234567890abcd'), '完整 key 不能出现在报告里');
  assert.ok(display.some(report => report.keyMasked === 'sk-1…abcd'));
});

test('setupHint 给出可直接复制的本机配置命令', () => {
  const hint = setupHint('relay');
  assert.match(hint, /\$env:RELAY_API_KEY/);
  assert.match(hint, /\$env:RELAY_BASE_URL/);
  assert.match(hint, /\$env:RELAY_MODEL/);
  assert.match(hint, /--provider relay/);

  const doubaoHint = setupHint('doubao');
  assert.match(doubaoHint, /\$env:ARK_API_KEY/);
  assert.doesNotMatch(doubaoHint, /ARK_BASE_URL/, '豆包有默认端点，不需要强制给 base URL');
  assert.match(doubaoHint, /--provider doubao/);
});

test('providerReadiness 在空环境下报告"一家都没配好"', () => {
  const readiness = providerReadiness({});
  assert.equal(readiness.anyReady, false);
  assert.deepEqual(readiness.readyIds, []);
  assert.equal(readiness.reports.length, PROVIDERS.length);
});

test('providerReadiness 能区分厂商与兼容层', () => {
  const readiness = providerReadiness({
    DEEPSEEK_API_KEY: 'k',
    DEEPSEEK_MODEL: 'deepseek-flash',
    RELAY_API_KEY: 'k',
    RELAY_BASE_URL: 'https://relay.example/v1',
    RELAY_MODEL: 'm',
  });
  assert.deepEqual(readiness.vendorReady, ['deepseek']);
  assert.deepEqual(readiness.readyIds.sort(), ['deepseek', 'relay']);
  assert.equal(providerIds().length, PROVIDERS.length);
});

// 下面几项证明「换一家厂商只需要换 baseUrl/model/key」：客户端不认厂商名，
// 只发标准 OpenAI Chat Completions 请求；用本机 HTTP 服务模拟任意兼容端点。

test('任意 OpenAI 兼容端点：标准请求、标准响应即可，不依赖厂商 SDK', async () => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(200, { 'Content-Type': 'application/json', 'x-request-id': 'req-1' });
      res.end(JSON.stringify({ model: 'any-model', choices: [{ message: { content: '{"summary":"ok","items":[],"limitations":[]}' } }], usage: { total_tokens: 7 } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const reply = await callDoubao({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'any-model',
      apiKey: 'sk-any',
      baseUrl: `http://127.0.0.1:${port}/v1`,
    });
    assert.equal(reply.content, '{"summary":"ok","items":[],"limitations":[]}');
    assert.equal(reply.model, 'any-model');
    assert.equal(reply.usage.total_tokens, 7);
    assert.equal(reply.requestId, 'req-1');
    assert.equal(seen[0].url, '/v1/chat/completions');
    assert.equal(seen[0].auth, 'Bearer sk-any');
    assert.equal(seen[0].body.model, 'any-model');
    assert.equal(seen[0].body.max_tokens, 2000, '默认预算不依赖厂商');
    assert.equal(seen[0].body.enable_thinking, undefined, '不向不认识的端点塞私有字段');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('厂商私有开关是 opt-in：只有显式打开才带 enable_thinking', async () => {
  let body;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      body = JSON.parse(raw);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await callDoubao({ messages: [], model: 'm', apiKey: 'k', baseUrl: `http://127.0.0.1:${port}/v1`, disableThinking: true });
    assert.equal(body.enable_thinking, false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('端点报错时把状态码与正文带出来，方便用户自查 key/模型名', async () => {
  const server = createServer((req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await assert.rejects(
      () => callDoubao({ messages: [], model: 'm', apiKey: 'bad', baseUrl: `http://127.0.0.1:${port}/v1` }),
      /HTTP 401.*invalid api key/s,
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('端点返回非 JSON 时明确报错，不吞掉内容', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html>gateway error</html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await assert.rejects(
      () => callDoubao({ messages: [], model: 'm', apiKey: 'k', baseUrl: `http://127.0.0.1:${port}/v1` }),
      /non-JSON.*gateway error/s,
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
