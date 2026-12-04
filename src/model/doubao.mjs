// Doubao (Volcengine Ark) chat-completions client.
//
// Ark exposes an OpenAI-compatible endpoint, so the project depends on no SDK.
// Credentials are never written to disk by this repository: the caller supplies
// ARK_API_KEY and DOUBAO_MODEL through the environment (or explicit options).

export const DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';

export function doubaoConfig(env = process.env, overrides = {}) {
  const apiKey = overrides.apiKey ?? env.ARK_API_KEY ?? '';
  const model = overrides.model ?? env.DOUBAO_MODEL ?? '';
  const baseUrl = (overrides.baseUrl ?? env.ARK_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const maxTokensRaw = overrides.maxTokens ?? env.ARK_MAX_TOKENS;
  const maxTokens = Number.isFinite(Number(maxTokensRaw)) && Number(maxTokensRaw) > 0 ? Number(maxTokensRaw) : 2000;
  const disableThinkingRaw = overrides.disableThinking ?? env.ARK_DISABLE_THINKING;
  const disableThinking = disableThinkingRaw === true || /^(1|true|yes)$/i.test(String(disableThinkingRaw ?? ''));
  return {
    apiKey,
    model,
    baseUrl,
    maxTokens,
    disableThinking,
    configured: Boolean(apiKey && model),
    missing: [!apiKey && 'ARK_API_KEY', !model && 'DOUBAO_MODEL'].filter(Boolean),
  };
}

export async function callDoubao({ messages, model, apiKey, baseUrl = DEFAULT_BASE_URL, temperature = 0.2, maxTokens = 2000, disableThinking = false, timeoutMs = 60000, fetchImpl = fetch }) {
  if (!apiKey) throw new Error('ARK_API_KEY is not set');
  if (!model) throw new Error('DOUBAO_MODEL is not set');
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const body = { model, messages, temperature, max_tokens: maxTokens };
  // Some OpenAI-compatible providers (for example DeepSeek reasoning models on
  // Aliyun MaaS) spend the completion budget on hidden reasoning tokens. The
  // flag is opt-in because Ark rejects unknown fields.
  if (disableThinking) body.enable_thinking = false;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Doubao API HTTP ${response.status}: ${text.slice(0, 600)}`);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Doubao API returned non-JSON: ${text.slice(0, 300)}`);
  }
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('Doubao API response has no choices[0].message.content');
  return { content, usage: json.usage ?? null, model: json.model ?? model, requestId: response.headers?.get?.('x-request-id') ?? null };
}
