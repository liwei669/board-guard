#!/usr/bin/env node
/**
 * 模型解释层入口：确定性审查 → 组装提示词 → 调某一家模型 API → 校验模型输出。
 *
 * 用法：
 *   node scripts/model-review.mjs case-01                      # 默认豆包（读 ARK_API_KEY / DOUBAO_MODEL）
 *   node scripts/model-review.mjs case-01 --provider deepseek   # 换一家：DeepSeek 官方 API
 *   node scripts/model-review.mjs case-01 --provider relay      # 中转站（OpenAI 兼容，不计厂商）
 *   node scripts/model-review.mjs case-01 --provider custom --base-url https://... --model x
 *   node scripts/model-review.mjs --list-providers              # 看本机每家的就绪情况
 *   node scripts/model-review.mjs case-01 --print-prompt        # 只产提示词，交给宿主执行
 *   node scripts/model-review.mjs case-01 --replay answer.json  # 用已有回答走同一套校验
 *
 * 退出码：0 通过；1 输入/执行/校验失败；3 案件本身没有可解释的结论。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { auditNetlist, normalizeNetlist } from '../src/audit.mjs';
import { buildModelRequest } from '../src/model/prompt.mjs';
import { callDoubao } from '../src/model/doubao.mjs';
import { describeProviders, resolveProvider, setupHint } from '../src/model/providers.mjs';
import { validateModelOutput } from '../src/model/validate.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const safe = path => {
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('Case path must be inside the repository');
  return target;
};
const read = path => JSON.parse(readFileSync(safe(path), 'utf8'));
const argOf = name => {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : null;
};

try {
  if (process.argv.includes('--probe')) {
    // 探针：任何 OpenAI 兼容端点都能用一条命令验证「key/端点/模型名」是否真能说话，
    // 不跑案例、不写文件；成功退出 0，失败退出 1，未配置退出 2。
    const providerId = argOf('--provider') || process.env.BOARDGUARD_PROVIDER || 'doubao';
    const settings = resolveProvider(providerId, process.env, {
      baseUrl: argOf('--base-url') ?? undefined,
      model: argOf('--model') ?? undefined,
    });
    const providerInfo = {
      id: settings.id,
      name: settings.name,
      vendor: settings.vendor,
      countsAsVendor: settings.countsAsVendor,
      baseUrl: settings.baseUrl,
      model: settings.model,
      configured: settings.configured,
    };
    if (!settings.configured) {
      console.log(JSON.stringify({ ok: false, provider: providerInfo, missing: settings.missing, setup: setupHint(settings.id) }, null, 2));
      process.exitCode = 2;
    } else {
      const startedAt = Date.now();
      try {
        const reply = await callDoubao({
          messages: [{ role: 'user', content: '只回复严格 JSON：{"ok":true}，不要任何解释或代码围栏。' }],
          model: settings.model,
          apiKey: settings.apiKey,
          baseUrl: settings.baseUrl,
          maxTokens: 64,
          disableThinking: settings.disableThinking,
          timeoutMs: 30000,
        });
        console.log(JSON.stringify({
          ok: true,
          provider: providerInfo,
          latencyMs: Date.now() - startedAt,
          model: reply.model,
          requestId: reply.requestId,
          usage: reply.usage,
          contentPreview: String(reply.content).slice(0, 200),
        }, null, 2));
        process.exitCode = 0;
      } catch (error) {
        console.log(JSON.stringify({
          ok: false,
          provider: providerInfo,
          latencyMs: Date.now() - startedAt,
          error: error.message,
        }, null, 2));
        process.exitCode = 1;
      }
    }
  } else if (process.argv.includes('--list-providers')) {
    const reports = describeProviders(process.env).map(({ apiKey, ...rest }) => ({
      ...rest,
      setup: setupHint(rest.id),
    }));
    console.log(JSON.stringify({ providers: reports }, null, 2));
    process.exitCode = 0;
  } else {
    const caseId = process.argv[2];
    if (!/^case-\d{2}$/.test(caseId || '')) throw new Error('Usage: node scripts/model-review.mjs case-01 [--provider id] [--print-prompt | --replay answer.json] [--out out/model]');
    const outDir = resolve(root, argOf('--out') || 'out/model');
    const manifest = read(`tests/cases/${caseId}.json`);
    const netlistText = readFileSync(safe(manifest.input), 'utf8');
    const config = read(manifest.config);
    const report = auditNetlist(netlistText, config);
    const netlist = normalizeNetlist(netlistText);
    const { messages, payload } = buildModelRequest({ report, netlist, caseId, config });

    const providerId = argOf('--provider') || process.env.BOARDGUARD_PROVIDER || 'doubao';
    const settings = resolveProvider(providerId, process.env, {
      baseUrl: argOf('--base-url') ?? undefined,
      model: argOf('--model') ?? undefined,
    });
    const providerInfo = {
      id: settings.id,
      name: settings.name,
      vendor: settings.vendor,
      countsAsVendor: settings.countsAsVendor,
      baseUrl: settings.baseUrl,
      model: settings.model,
    };

    const record = {
      caseId,
      generatedAt: new Date().toISOString(),
      auditStatus: report.status,
      findings: report.findings.length,
      inputSha256: createHash('sha256').update(netlistText).digest('hex'),
      provider: providerInfo,
      payload,
      messages,
    };
    mkdirSync(outDir, { recursive: true });
    const requestPath = resolve(outDir, `${caseId}.request.json`);
    writeFileSync(requestPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');

    if (process.argv.includes('--print-prompt')) {
      console.log(JSON.stringify({ caseId, provider: providerInfo.id, findings: report.findings.length, request: requestPath, messages }, null, 2));
      process.exitCode = 0;
    } else if (report.findings.length === 0) {
      console.log(JSON.stringify({ caseId, status: report.status, message: '没有可解释的结论，未调用模型。', request: requestPath }, null, 2));
      process.exitCode = 3;
    } else {
      const replay = argOf('--replay');
      let reply;
      let transport;
      if (replay) {
        const raw = readFileSync(resolve(process.cwd(), replay), 'utf8').trim();
        let content = raw;
        try {
          const parsed = JSON.parse(raw);
          if (typeof parsed?.content === 'string') content = parsed.content;
          else if (typeof parsed === 'object') content = JSON.stringify(parsed);
        } catch { /* raw text is already the model content */ }
        reply = { content, usage: null, model: 'replayed', requestId: null };
        transport = 'replay';
      } else {
        if (!settings.configured) {
          throw new Error(
            `${settings.name} 未配置，缺少：${settings.missing.join(', ')}。\n`
            + `在本机这样配：${setupHint(settings.id)}\n`
            + `或先跑 node scripts/model-check.mjs 看每一家的就绪情况；`
            + `也可以用 --print-prompt 交给宿主执行，或 --replay 复用已有回答。提示词已写入 ${requestPath}`,
          );
        }
        reply = await callDoubao({
          messages,
          model: settings.model,
          apiKey: settings.apiKey,
          baseUrl: settings.baseUrl,
          maxTokens: settings.maxTokens,
          disableThinking: settings.disableThinking,
        });
        transport = 'chat-completions';
      }

      const responseRecord = {
        caseId,
        receivedAt: new Date().toISOString(),
        transport,
        provider: providerInfo,
        model: reply.model,
        baseUrl: transport === 'replay' ? null : settings.baseUrl,
        usage: reply.usage,
        requestId: reply.requestId,
        content: reply.content,
      };
      const responsePath = resolve(outDir, `${caseId}.response.json`);
      writeFileSync(responsePath, `${JSON.stringify(responseRecord, null, 2)}\n`, 'utf8');

      const { data, errors } = validateModelOutput(reply.content, { report, netlist });
      const validatedPath = resolve(outDir, `${caseId}.validated.json`);
      writeFileSync(validatedPath, `${JSON.stringify({ caseId, ok: errors.length === 0, errors, data }, null, 2)}\n`, 'utf8');
      console.log(JSON.stringify({
        caseId,
        provider: providerInfo.id,
        vendor: providerInfo.vendor,
        transport,
        model: reply.model,
        findings: report.findings.length,
        valid: errors.length === 0,
        errors,
        request: requestPath,
        response: responsePath,
        validated: validatedPath,
      }, null, 2));
      process.exitCode = errors.length === 0 ? 0 : 1;
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}