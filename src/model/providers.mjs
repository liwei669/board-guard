// 模型厂商接入登记表：每一家都能在同一套代码、同一组案例上跑。
//
// 设计目标（用户口径）：不是"我们只在豆包上跑过"，而是"任何人拿到自己的 key，在**自己的电脑上**
// 都能把 BoardGuard 的模型解释层跑起来，并且清楚知道自己跑的是哪家"。
//
// 所有厂商共用一个 OpenAI Chat Completions 兼容客户端（src/model/doubao.mjs 里的 callDoubao），
// 区别只有三件事：baseUrl、model、apiKey。所以这里按"环境变量名 + 默认端点 + 默认模型"来登记，
// 不引入任何 SDK，也不把 key 写进仓库。

/**
 * provider 登记项字段：
 * - countsAsVendor：这家是否计入"已验证厂商数"。中转站 / 兼容层 / 自建代理一律 false。
 * - baseUrl / model 为 null 表示必须由环境变量给出（不替用户瞎猜模型名）。
 * - apiKeyEnv / baseUrlEnv / modelEnv / maxTokensEnv 是**唯一**的配置入口，全部走环境变量。
 */
export const PROVIDERS = Object.freeze([
  Object.freeze({
    id: 'doubao',
    name: '豆包（火山方舟 Ark API）',
    vendor: '豆包 / 火山方舟',
    countsAsVendor: true,
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-2-1-lite-260915',
    apiKeyEnv: 'ARK_API_KEY',
    baseUrlEnv: 'ARK_BASE_URL',
    modelEnv: 'DOUBAO_MODEL',
    maxTokensEnv: 'ARK_MAX_TOKENS',
    disableThinkingEnv: 'ARK_DISABLE_THINKING',
    docs: 'docs/model/doubao.md',
    note: 'Ark 是 OpenAI 兼容端点；默认模型为 2026-12-04 实测的快照名。',
  }),
  Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek 官方 API',
    vendor: 'DeepSeek',
    countsAsVendor: true,
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    baseUrlEnv: 'DEEPSEEK_BASE_URL',
    modelEnv: 'DEEPSEEK_MODEL',
    maxTokensEnv: 'DEEPSEEK_MAX_TOKENS',
    disableThinkingEnv: 'DEEPSEEK_DISABLE_THINKING',
    docs: 'docs/model/deepseek.md',
    note: '官方 base URL 不带 /v1；客户端会拼 /chat/completions。',
  }),
  Object.freeze({
    id: 'openai',
    name: 'OpenAI 官方 API',
    vendor: 'OpenAI',
    countsAsVendor: true,
    baseUrl: 'https://api.openai.com/v1',
    model: null,
    apiKeyEnv: 'OPENAI_API_KEY',
    baseUrlEnv: 'OPENAI_BASE_URL',
    modelEnv: 'OPENAI_MODEL',
    maxTokensEnv: 'OPENAI_MAX_TOKENS',
    disableThinkingEnv: null,
    docs: 'docs/model/providers.md',
    note: '必须是你自己的官方 key + 官方直连；模型名由 OPENAI_MODEL 指定，不替用户猜。',
  }),
  Object.freeze({
    id: 'relay',
    name: '中转站（OpenAI 兼容）',
    vendor: null,
    countsAsVendor: false,
    baseUrl: null,
    model: null,
    apiKeyEnv: 'RELAY_API_KEY',
    baseUrlEnv: 'RELAY_BASE_URL',
    modelEnv: 'RELAY_MODEL',
    maxTokensEnv: 'RELAY_MAX_TOKENS',
    disableThinkingEnv: 'RELAY_DISABLE_THINKING',
    docs: 'docs/model/providers.md',
    note: '例如 Sub2API（https://relay.example.invalid/v1）。中转站拿不到不可变快照与官方请求 ID，只算兼容层，不计厂商数。',
  }),
  Object.freeze({
    id: 'custom',
    name: '任意 OpenAI 兼容端点',
    vendor: null,
    countsAsVendor: false,
    baseUrl: null,
    model: null,
    apiKeyEnv: 'CUSTOM_API_KEY',
    baseUrlEnv: 'CUSTOM_BASE_URL',
    modelEnv: 'CUSTOM_MODEL',
    maxTokensEnv: 'CUSTOM_MAX_TOKENS',
    disableThinkingEnv: 'CUSTOM_DISABLE_THINKING',
    docs: 'docs/model/providers.md',
    note: '本机已配置的任何 OpenAI 兼容端点（公司网关、自建代理、云厂商兼容模式）。',
  }),
]);

const DEFAULT_MAX_TOKENS = 2000;

export function providerIds() {
  return PROVIDERS.map(profile => profile.id);
}

export function providerById(id) {
  return PROVIDERS.find(profile => profile.id === id) ?? null;
}

/** key 脱敏：只留前 4 后 4，长度不足则全遮。 */
export function maskSecret(value) {
  const text = String(value ?? '');
  if (!text) return '<未设置>';
  if (text.length <= 8) return '*'.repeat(text.length);
  return `${text.slice(0, 4)}…${text.slice(-4)}`;
}

function envValue(env, name) {
  if (!name) return undefined;
  const value = env?.[name];
  return value === undefined || value === null || String(value).trim() === '' ? undefined : String(value).trim();
}

/**
 * 把某一家厂商解析成可执行配置。
 * 解析顺序：显式 overrides > 该厂商自己的环境变量 > 登记表默认值。
 * 返回的 missing 是"缺哪些环境变量"，configured 为 false 时不要发请求。
 */
export function resolveProvider(id, env = process.env, overrides = {}) {
  const profile = providerById(id);
  if (!profile) {
    throw new Error(`未知 provider: ${id}（可用: ${providerIds().join(', ')}）`);
  }
  const apiKey = overrides.apiKey ?? envValue(env, profile.apiKeyEnv) ?? '';
  const rawBaseUrl = overrides.baseUrl ?? envValue(env, profile.baseUrlEnv) ?? profile.baseUrl ?? '';
  const baseUrl = String(rawBaseUrl).replace(/\/+$/, '');
  const model = overrides.model ?? envValue(env, profile.modelEnv) ?? profile.model ?? '';
  const maxTokensRaw = overrides.maxTokens ?? envValue(env, profile.maxTokensEnv);
  const maxTokens = Number.isFinite(Number(maxTokensRaw)) && Number(maxTokensRaw) > 0
    ? Number(maxTokensRaw)
    : DEFAULT_MAX_TOKENS;
  const disableThinkingRaw = overrides.disableThinking ?? envValue(env, profile.disableThinkingEnv);
  const disableThinking = disableThinkingRaw === true || /^(1|true|yes)$/i.test(String(disableThinkingRaw ?? ''));

  const missing = [];
  if (!apiKey) missing.push(profile.apiKeyEnv);
  if (!baseUrl) missing.push(profile.baseUrlEnv);
  if (!model) missing.push(profile.modelEnv);

  return {
    id: profile.id,
    name: profile.name,
    vendor: profile.vendor,
    countsAsVendor: profile.countsAsVendor,
    docs: profile.docs,
    note: profile.note,
    apiKey,
    baseUrl,
    model,
    maxTokens,
    disableThinking,
    configured: missing.length === 0,
    missing,
    keyMasked: maskSecret(apiKey),
    baseUrlSource: overrides.baseUrl ? '--base-url' : envValue(env, profile.baseUrlEnv) ? profile.baseUrlEnv : '默认值',
    modelSource: overrides.model ? '--model' : envValue(env, profile.modelEnv) ? profile.modelEnv : '默认值',
  };
}

/** 生成"在自己电脑上怎么跑"的 PowerShell 片段（不含真实 key）。 */
export function setupHint(profileOrId) {
  const profile = typeof profileOrId === 'string' ? providerById(profileOrId) : profileOrId;
  if (!profile) throw new Error(`未知 provider: ${profileOrId}`);
  const lines = [`$env:${profile.apiKeyEnv} = '<你的 key>'`];
  if (!profile.baseUrl) lines.push(`$env:${profile.baseUrlEnv} = '<端点 base URL，例如 https://relay.example.invalid/v1>'`);
  if (!profile.model) lines.push(`$env:${profile.modelEnv} = '<模型名>'`);
  lines.push(`node scripts/model-review.mjs case-01 --provider ${profile.id}`);
  return lines.join('; ');
}

/** 逐家报告：本机现在能不能直接调；不能调缺什么；缺的怎么补。 */
export function describeProviders(env = process.env, overridesById = {}) {
  return PROVIDERS.map(profile =>
    resolveProvider(profile.id, env, overridesById[profile.id] ?? {}));
}

/** 判断一家是否有直连能力（用于报告"本机没有官方直连"这类结论）。 */
export function providerReadiness(env = process.env) {
  const reports = describeProviders(env);
  const ready = reports.filter(report => report.configured);
  return {
    reports,
    readyIds: ready.map(report => report.id),
    vendorReady: ready.filter(report => report.countsAsVendor).map(report => report.id),
    anyReady: ready.length > 0,
  };
}
