# 模型厂商接入：在**你自己的电脑上**把 BoardGuard 跑起来

日期：2026-12-04（本机实测）

这份文档解决一个问题：**不要因为"我们只在豆包上跑过"就用不了**。BoardGuard 的模型解释层只依赖 OpenAI Chat Completions 兼容接口，所以任何一家厂商 / 中转站 / 自建网关，只要在你自己的电脑上给出 `baseUrl + model + apiKey` 三项，就能跑同一套命令、同一组案例（`case-01…04`）、同一套输出校验。

## 1. 一条命令看本机现状

```powershell
node scripts/model-check.mjs            # 逐家列出：端点、模型、key 是否就绪、缺什么、怎么补
node scripts/model-check.mjs --json     # 机器可读，便于贴进记录
node scripts/model-check.mjs --live     # 对已就绪的端点做 GET /models 探活
node scripts/model-check.mjs --live-chat --provider relay   # 发一次最小对话（几十 token）
node scripts/model-review.mjs --probe --provider custom      # 探针：只发一次最小对话，验证 key/端点/模型名
node scripts/model-review.mjs --probe --provider relay       # 同上；成功 0 / 失败 1 / 没配好 2
```

退出码：`0` 至少一家可用（`--live*` 时要求探活通过）/ `2` 一家都没配好 / `1` 执行错误。**不会打印 key 明文**，只显示 `sk-1…abcd` 这种脱敏形式。

## 2. 逐家怎么接（同一套代码，只换三项配置）

| provider | 厂商 | 需要的环境变量 | 默认端点 | 默认模型 | 计厂商数 |
|---|---|---|---|---|---|
| `doubao` | 豆包 / 火山方舟 | `ARK_API_KEY`、`DOUBAO_MODEL`（可选 `ARK_BASE_URL`、`ARK_MAX_TOKENS`、`ARK_DISABLE_THINKING`） | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-2-1-lite-260915` | 是 |
| `deepseek` | DeepSeek 官方 | `DEEPSEEK_API_KEY`、`DEEPSEEK_MODEL`（可选 `DEEPSEEK_BASE_URL` 等） | `https://api.deepseek.com` | `deepseek-flash` | 是 |
| `openai` | OpenAI 官方 | `OPENAI_API_KEY`、`OPENAI_MODEL`（模型名必须你自己给） | `https://api.openai.com/v1` | 无（不替你猜） | 是 |
| `relay` | 中转站 / 代理 | `RELAY_API_KEY`、`RELAY_BASE_URL`、`RELAY_MODEL` | 无（必须自己给） | 无 | 否（兼容层） |
| `custom` | 任意 OpenAI 兼容端点 | `CUSTOM_API_KEY`、`CUSTOM_BASE_URL`、`CUSTOM_MODEL` | 无（必须自己给） | 无 | 否（兼容层） |

环境变量名是唯一入口；key 不落盘、不进仓库。`ARK_*` / `DOUBAO_MODEL` 是历史变量名，继续有效（`--provider doubao` 就是读它们）。

### 2.1 豆包（火山方舟 Ark API）

```powershell
$env:ARK_API_KEY  = '<方舟 API Key>'
$env:DOUBAO_MODEL = 'doubao-seed-2-1-lite-260915'
node scripts/model-check.mjs --provider doubao --live-chat
node scripts/model-review.mjs case-01 --provider doubao --out out/model
```

### 2.2 DeepSeek 官方 API

```powershell
$env:DEEPSEEK_API_KEY  = 'sk-...'
node scripts/model-check.mjs --provider deepseek --live-chat
node scripts/model-review.mjs case-01 --provider deepseek --out out/model-deepseek
```

注意官方 base URL 不带 `/v1`，客户端会拼 `/chat/completions`。

### 2.3 OpenAI 官方 API

```powershell
$env:OPENAI_API_KEY = 'sk-...'
$env:OPENAI_MODEL   = '<你账号下真实存在的模型名>'
node scripts/model-check.mjs --provider openai --live-chat
node scripts/model-review.mjs case-01 --provider openai --out out/model-openai
```

这条路径要求**你自己的官方 key + 官方直连**。本机没有官方直连（Codex 走中转站）时，请用 2.4；`未核实` 的结论就是这么来的，不是"OpenAI 跑不动"。

### 2.4 中转站（例如 Sub2API）—— 本机 Codex 实际走的路

```powershell
$env:RELAY_API_KEY  = '<中转站 key>'
$env:RELAY_BASE_URL = 'https://relay.example.invalid/v1'
$env:RELAY_MODEL    = 'gpt-6.1-sol'
node scripts/model-check.mjs --provider relay --live-chat
node scripts/model-review.mjs case-01 --provider relay --out out/model-relay
```

中转站拿不到不可变模型快照与官方请求 ID，所以它**只算兼容层、不计厂商数**；但它足以证明"工具链在你自己的电脑上能跑"。

### 2.5 任意厂商的 OpenAI 兼容端点

```powershell
$env:CUSTOM_API_KEY     = '<key>'
$env:CUSTOM_BASE_URL    = 'https://<host>/compatible-mode/v1'
$env:CUSTOM_MODEL       = '<模型名>'
$env:CUSTOM_MAX_TOKENS  = '4000'     # 推理型模型建议调大
$env:CUSTOM_DISABLE_THINKING = '1'   # 端点支持 enable_thinking=false 时打开
node scripts/model-check.mjs --provider custom --live-chat
node scripts/model-review.mjs case-01 --provider custom --out out/model-custom
```

`--base-url` / `--model` 也可以临时覆盖，免去设环境变量（key 仍然只从环境变量读，避免进 shell 历史）。

### 2.6 常见厂商兼容端点速查（自带 key 即可，不用改代码）

下面只是端点拼写示例；**模型名必须填你账号下真实存在的那个**（不替你猜）。我们不需要收集任何一家的 key，仓库也不存 key。

| 厂商 | base URL（`CUSTOM_BASE_URL` / `--base-url`） | 模型名示例 | 备注 |
|---|---|---|---|
| OpenAI | `https://api.openai.com/v1` | 账号下模型名 | 官方直连；也可 `--provider openai` |
| Anthropic Claude | `https://api.anthropic.com/v1` | `claude-*` | 用其 OpenAI SDK 兼容端点；模型名以控制台为准 |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-*` | 官方 OpenAI 兼容层 |
| 豆包 / 火山方舟 | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-2-1-lite-260915` | 本仓库已实测 |
| DeepSeek 官方 | `https://api.deepseek.com` | `deepseek-flash` | 本仓库已实测 |
| 通义千问（DashScope） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-*` | 兼容模式 |
| Kimi（Moonshot） | `https://api.moonshot.cn/v1` | `kimi-*` | |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-*` | |
| MiniMax | `https://api.minimax.chat/v1` | `MiniMax-*` / `abab*` | |
| xAI Grok | `https://api.x.ai/v1` | `grok-*` | |
| Mistral | `https://api.mistral.ai/v1` | `mistral-*` | |
| 本地 Ollama | `http://127.0.0.1:11434/v1` | 本地拉过的模型名 | 无需真 key，填任意非空值即可（`CUSTOM_API_KEY=local`） |
| 本地 vLLM / SGLang | `http://127.0.0.1:8000/v1` | 部署时起的模型名 | 同上 |
| 聚合 / 中转（OpenRouter、硅基流动、Sub2API…） | 各自文档给的 `/v1` | 各自模型名 | 能跑但**不计厂商数**（拿不到官方快照与官方请求 ID） |

一条命令验证：

```powershell
$env:CUSTOM_API_KEY  = "<你的 key>"
$env:CUSTOM_BASE_URL = "https://<上面任一 base URL>"
$env:CUSTOM_MODEL    = "<模型名>"
node scripts/model-review.mjs --probe --provider custom   # 先确认能说话
node scripts/model-review.mjs case-01 --provider custom --out out/model-custom  # 再跑同一组案例
```

适配层不认厂商名、不发厂商私有字段（`enable_thinking` 这类开关默认不带、显式打开才发）；换一家只换三项配置，代码不动。这条链路由本机 mock 端点的离线测试覆盖（标准请求/标准响应、401、非 JSON 响应），不依赖任何厂商 key。
## 3. 一条 key 都没有时的兜底（也是"任何电脑都能跑"的路径）

```powershell
node scripts/model-review.mjs case-01 --print-prompt   # 产出提示词 + request.json
# 交给任何宿主（豆包桌面版 / Codex / Claude Code / DSH / 自研框架）执行
node scripts/model-review.mjs case-01 --replay answer.json  # 用宿主回答走同一套校验
```

`--print-prompt` / `--replay` 不需要任何 key，也不会写死某家模型：校验器只认"这条 finding 是否真实、位号/引脚/网络是否存在"。

## 4. 本机实测（2026-12-04）

用本机已配置的一个 OpenAI 兼容端点（阿里云 MaaS 兼容模式，走 `custom`）跑通链路，**这一步证明接口本身可用，不代表任何厂商验证**：

| 案例 | 结果 | total tokens | 备注 |
|---|---|---:|---|
| case-01 | `valid=true`、退出 0 | 2865 | |
| case-02 | `valid=true`、退出 0 | 2692 | |
| case-03 | `valid=true`、退出 0 | 1415 | 首次跑曾因推理 token 挤占预算被截断，重跑通过 |
| case-04 | 校验器拦截：`items[0].fix.value is required for change-value` | 1875 | 该端点在这例上连续 3 次不给 `fix.value`；**接口与校验器都正常**，是模型输出质量问题 |

配置：`CUSTOM_MAX_TOKENS=4000`、`CUSTOM_DISABLE_THINKING=1`。产物在 `out/model-custom/`（gitignored）。

结论口径：
- **接口层**：5 个 provider 共用同一个客户端，任意 OpenAI 兼容端点可接，已在本机实测跑通；
- **厂商层**：只有拿到官方 key、官方直连、可核实的模型快照与原始 I/O，才计入"已验证厂商数"（当前 2 家：豆包 / DeepSeek 官方 API）；
- 中转站、兼容模式、DSH 内置端点都只算"兼容层"，不冒充厂商。

## 5. 相关命令与文件

```powershell
node scripts/model-check.mjs                 # 接入自检（本机）
node scripts/model-review.mjs --list-providers   # 每家的就绪状态与配置片段
node scripts/model-review.mjs case-01 --provider deepseek  # 换一家
```

- 端到端校验逻辑：`src/model/validate.mjs`（只允许解释真实 finding，位号/引脚/网络必须真实存在）
- 客户端：`src/model/doubao.mjs`（OpenAI 兼容，无 SDK）
- 登记表：`src/model/providers.mjs`
- 各厂商的历史实测记录：`docs/model/doubao.md`、`docs/model/deepseek.md`
- 厂商口径与计数规则：`docs/兼容性验证.md`