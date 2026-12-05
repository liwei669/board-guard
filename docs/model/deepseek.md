# 模型层：DeepSeek（官方 API）

BoardGuard 的模型层只负责解释确定性审查的 finding、在已有器件与网络范围内提出最小修改建议；判定、电压计算和最终采纳仍由确定性代码完成。

DeepSeek 通过官方 OpenAI 兼容接口接入，复用仓库已有的 `src/model/doubao.mjs` 客户端。`ARK_*` / `DOUBAO_MODEL` 是历史变量名，实际可以指向任意 OpenAI 兼容端点；这不影响把厂商登记为 DeepSeek。

## 官方 API 参数

| 项目 | 值 |
|---|---|
| Base URL | `https://api.deepseek.com` |
| Chat 端点 | `https://api.deepseek.com/chat/completions` |
| 模型名 | `deepseek-flash`（DeepSeek-V4.1-Flash-1017）或 `deepseek-v4-pro`（DeepSeek-V4-Pro-0813） |
| 已弃用名称 | `deepseek-chat`、`deepseek-reasoner`（2026-07-24 起弃用，不要用于新记录） |
| 接入方式 | API（OpenAI Chat Completions 兼容） |

官方参数见 [首次调用 API](https://api-docs.deepseek.com/zh-cn)、[模型与价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 与 [更新日志](https://api-docs.deepseek.com/zh-cn/updates/)。

## 运行命令

```powershell
$env:ARK_API_KEY = 'sk-...'                 # DeepSeek 官方 API Key；变量名为历史遗留
$env:ARK_BASE_URL = 'https://api.deepseek.com'
$env:DOUBAO_MODEL = 'deepseek-flash'
$env:ARK_MAX_TOKENS = '4000'

Set-Location C:\BoardGuard
node scripts/model-review.mjs case-01 --out out/model-deepseek
node scripts/model-review.mjs case-02 --out out/model-deepseek
node scripts/model-review.mjs case-03 --out out/model-deepseek
node scripts/model-review.mjs case-04 --out out/model-deepseek
```

`--out out/model-deepseek` 用来和豆包的 `out/model/` 证据分开，避免互相覆盖。API Key 只从环境变量读取，不写进仓库。

## 验证状态

| 项目 | 状态 |
|---|---|
| 代码接入 | 完成：复用 OpenAI 兼容客户端，无需新增 SDK |
| 官方 API 实测 | **通过（2026-12-04）**：`deepseek-flash`，Base URL `https://api.deepseek.com`，`case-01…04` 全部 `valid=true`、`errors=[]`，每例 1 条 finding |
| 模型版本 | `DeepSeek-V4.1-Flash-1017` |
| 与宿主的区别 | 本文记录模型解释 API 测试；宿主接入和新版工具调查分别验收 |

### 实测记录（2026-12-04）

| 案例 | 结果 | findings | total tokens | 证据 |
|---|---|---:|---:|---|
| case-01 | `valid=true`，`errors=[]` | 1 | 3358 | `out/model-deepseek/case-01.response.json`、`.validated.json` |
| case-02 | `valid=true`，`errors=[]` | 1 | 3376 | `out/model-deepseek/case-02.response.json`、`.validated.json` |
| case-03 | `valid=true`，`errors=[]` | 1 | 2295 | `out/model-deepseek/case-03.response.json`、`.validated.json` |
| case-04 | `valid=true`，`errors=[]` | 1 | 3805 | `out/model-deepseek/case-04.response.json`、`.validated.json` |

公开的 [历史摘要](../logs/DeepSeek-2026-12-04.jsonl) 只保留模型版本、案例、验证结果、用量和源请求/响应 SHA-256。原始请求、响应、路由与本机路径不再分发；摘要不能用于重放完整原始调用，也不证明新版工具调查完成。

本轮固定 `ARK_MAX_TOKENS=4000`，用于控制延迟和复现；需要更长输出时再调大。16k 配置没有作为本文实测配置。

## 网页版与 DSH

- **DeepSeek 网页版**只能人工复制提示词和回答，用 `--print-prompt` / `--replay` 走同一套校验；它属于 `transport=replay`，不是 API 实测，也不能固定模型快照，不能登记为厂商验证。
- **DSH** 属于宿主接入，与模型 API 验证分开登记；不根据用户自己的路由配置推断官方厂商归属。

## 边界

这次只验证 `deepseek-flash` 的 `DeepSeek-V4.1-Flash-1017` 快照，不外推到 `deepseek-v4-pro` 或其他版本。模型负责解释与建议，最终判定仍由确定性代码复算；模型输出不直接进入报告。
