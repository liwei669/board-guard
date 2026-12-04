#!/usr/bin/env node
// 模型厂商接入自检：在**你自己的电脑上**逐家确认"能不能调、缺什么、怎么补"。
//
// 只读环境变量，不发请求（除非加 --live / --live-chat），不打印 key 明文。
//
// 用法：
//   node scripts/model-check.mjs                 # 逐家看就绪情况（不联网）
//   node scripts/model-check.mjs --json          # 同上，机器可读
//   node scripts/model-check.mjs --live          # 对已就绪的端点做 GET /models 探活
//   node scripts/model-check.mjs --live-chat     # 对已就绪的端点发一次最小对话（约几十 token）
//   node scripts/model-check.mjs --provider relay --live-chat
//
// 退出码：0 至少一家可调（--live/--live-chat 时要求探活也通过）；2 一家都没配好；1 执行错误。

import { callDoubao } from '../src/model/doubao.mjs';
import { PROVIDERS, describeProviders, maskSecret, providerIds, setupHint } from '../src/model/providers.mjs';

const args = process.argv.slice(2);
const has = name => args.includes(name);
const argOf = name => {
  const index = args.indexOf(name);
  return index > 0 ? args[index + 1] : null;
};

function endpointFor(baseUrl) {
  const trimmed = String(baseUrl).replace(/\/+$/, '');
  return `${trimmed}/models`;
}

async function probeModels(report) {
  try {
    const response = await fetch(endpointFor(report.baseUrl), {
      method: 'GET',
      headers: { Authorization: `Bearer ${report.apiKey}` },
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    return { ok: response.ok, status: response.status, detail: text.slice(0, 300) };
  } catch (error) {
    return { ok: false, status: null, detail: error.message };
  }
}

async function probeChat(report) {
  try {
    const reply = await callDoubao({
      messages: [{ role: 'user', content: '只回答两个字：可以' }],
      model: report.model,
      apiKey: report.apiKey,
      baseUrl: report.baseUrl,
      maxTokens: 64,
      timeoutMs: 60000,
      disableThinking: report.disableThinking,
    });
    return { ok: true, status: 200, detail: JSON.stringify({ model: reply.model, content: reply.content.slice(0, 60), usage: reply.usage }) };
  } catch (error) {
    return { ok: false, status: null, detail: error.message.slice(0, 300) };
  }
}

const only = argOf('--provider');
if (only && !providerIds().includes(only)) {
  console.error(`未知 provider: ${only}（可用: ${providerIds().join(', ')}）`);
  process.exit(1);
}

let reports = describeProviders(process.env);
if (only) reports = reports.filter(report => report.id === only);

const live = has('--live');
const liveChat = has('--live-chat');

for (const report of reports) {
  if ((live || liveChat) && report.configured) {
    report.probe = liveChat ? await probeChat(report) : await probeModels(report);
  }
}

const summary = reports.map(report => ({
  provider: report.id,
  name: report.name,
  vendor: report.vendor,
  countsAsVendor: report.countsAsVendor,
  ready: report.configured,
  baseUrl: report.baseUrl,
  model: report.model,
  apiKey: maskSecret(report.apiKey),
  missing: report.missing,
  setup: setupHint(report.id),
  note: report.note,
  probe: report.probe ?? null,
}));

const ready = summary.filter(item => item.ready);
const probedOk = summary.filter(item => item.probe?.ok);
const exitCode = (live || liveChat)
  ? (probedOk.length > 0 ? 0 : ready.length > 0 ? 2 : 2)
  : (ready.length > 0 ? 0 : 2);

if (has('--json')) {
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), providers: summary }, null, 2));
} else {
  console.log('BoardGuard 模型厂商接入自检（本机）');
  console.log('');
  for (const item of summary) {
    const state = item.probe
      ? (item.probe.ok ? `探活通过（${item.probe.status ?? '—'}）` : `探活失败：${item.probe.detail}`)
      : item.ready ? '已就绪（未联网）' : `未配置（缺 ${item.missing.join(', ')}）`;
    console.log(`- ${item.provider.padEnd(9)} ${item.name}`);
    console.log(`  端点：${item.baseUrl || '<未设置>'}  模型：${item.model || '<未设置>'}  key：${item.apiKey}`);
    console.log(`  状态：${state}${item.countsAsVendor ? '' : '（兼容层，不计厂商数）'}`);
    if (!item.ready) console.log(`  本机怎么配：${item.setup}`);
    if (item.note) console.log(`  说明：${item.note}`);
    console.log('');
  }
  const vendorReady = ready.filter(item => item.countsAsVendor).map(item => item.provider);
  console.log(`小结：${ready.length ? `已就绪 ${ready.length} 家（${ready.map(item => item.provider).join(', ')}）` : '本机一家都没配好'}`);
  console.log(`      计入厂商数的已就绪：${vendorReady.length ? vendorReady.join(', ') : '无'}`);
  if (!ready.length) {
    console.log('      没有任何 key 时仍可跑：--print-prompt 交给宿主执行，或 --replay 复用已有回答。');
  }
}

process.exitCode = exitCode;