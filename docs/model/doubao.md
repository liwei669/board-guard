# 模型层：豆包（Volcengine Ark）

BoardGuard 的模型层只做两件事：把确定性审查的结论解释成人话，在已有器件与网络范围内提出最小修改。
判定、计算和最终采纳都不交给模型：模型输出必须先通过结构校验，修改建议仍要由确定性复查确认。

优先接入豆包，因此默认适配的是火山方舟（Ark）的 OpenAI 兼容接口，不依赖任何 SDK。

## 两种接入方式

| 方式 | 用途 | 命令 |
|---|---|---|
| Ark API | 可复现的自动调用，需要 `ARK_API_KEY` 与 `DOUBAO_MODEL` | `node scripts/model-review.mjs case-01` |
| 宿主回放 | 没有密钥时，把同一份提示词交给豆包桌面版执行，再把回答接回同一套校验 | `node scripts/model-review.mjs case-01 --print-prompt` → 宿主执行 → `--replay answer.json` |

两种方式产出同一组文件：`out/model/<case>.request.json`（提示词与审计事实）、`.response.json`（原始回答与用量）、`.validated.json`（校验结果）。

注意：`DOUBAO_MODEL` 填自定义接入点时，必须确认该接入点的底模是豆包。本机曾有一个 `ep-m-20261025161220-f5g2j`，实际返回 `deepseek-v4-1-flash-economy-261017`，它不是豆包，不能用来登记豆包实测。

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `ARK_API_KEY` | API 方式必填 | 方舟控制台的 API Key，只从环境读取，不落盘 |
| `DOUBAO_MODEL` | API 方式必填 | 方舟上的模型 ID 或推理接入点 ID，需把实际名称与版本写进本文件 |
| `ARK_BASE_URL` | 否 | 默认 `https://ark.cn-beijing.volces.com/api/v3` |
| `ARK_MAX_TOKENS` | 否 | 覆盖默认输出上限 2000；思考模型被截断时调大 |
| `ARK_DISABLE_THINKING` | 否 | `true` 时请求体带 `enable_thinking: false`，仅用于支持该字段的 OpenAI 兼容端点 |

```bash
export ARK_API_KEY=...
export DOUBAO_MODEL=...
node scripts/model-review.mjs case-01
```

PowerShell：

```powershell
$env:ARK_API_KEY = '...'
$env:DOUBAO_MODEL = '...'
node scripts/model-review.mjs case-01
```

## 提示词与校验

提示词由 `src/model/prompt.mjs` 生成，包含：确定性结论（含手册证据）、涉及的器件与引脚网络、声明的电源轨、本次审查的边界。
系统提示明确禁止模型重新计算电压、发明器件/网络/引脚，并要求每条结论恰好对应一个 `findingId`。

`src/model/validate.mjs` 做硬校验：

- 只能解释本次审查真实存在的 `F1…Fn`，缺一条或多一条都判失败；
- 修改建议里的位号必须在这块板上，引脚必须属于该器件；
- `fromNet` / `toNet` 必须是网表里真实存在的网络；
- `action`、`confidence` 只能取枚举值；
- 输出必须是 JSON，允许被 Markdown 代码块包住，但不允许夹带其它结论。

校验失败时退出 1，原始回答仍保留在 `.response.json`，不会进入报告。

## 验证状态

| 项目 | 状态 |
|---|---|
| 代码接入 | 完成（API 客户端、提示词、校验器、CLI、54 项回归中的模型层用例） |
| 夹具回放 | 通过：`node scripts/model-review.mjs case-01 --replay tests/fixtures/model/case-01.answer.json` |
| Ark API 实测 | **通过（2026-12-04）**：模型 `doubao-seed-2-1-lite-260915`，方舟北京 `https://ark.cn-beijing.volces.com/api/v3`，`case-01…04` 全部 `valid=true`、`errors=[]`，每例 1 条 finding |
| 第三方 OpenAI 兼容端点 | 用户自行验证；协议兼容不等于该厂商已实测 |
| 模型名称/版本 | `doubao-seed-2-1-lite-260915`（方舟控制台显示 `Doubao-Seed-2.1-lite`） |

### 实测记录（2026-12-04）

| 案例 | 结果 | findings | total tokens | 证据 |
|---|---|---:|---:|---|
| case-01 | `valid=true`，`errors=[]` | 1 | 5589 | `out/model/case-01.response.json`、`.validated.json` |
| case-02 | `valid=true`，`errors=[]` | 1 | 6252 | `out/model/case-02.response.json`、`.validated.json` |
| case-03 | `valid=true`，`errors=[]` | 1 | 4165 | `out/model/case-03.response.json`、`.validated.json` |
| case-04 | `valid=true`，`errors=[]` | 1 | 6606 | `out/model/case-04.response.json`、`.validated.json` |

运行命令：

```powershell
$env:ARK_API_KEY = '...'
$env:DOUBAO_MODEL = 'doubao-seed-2-1-lite-260915'
$env:ARK_MAX_TOKENS = '8000'
Set-Location C:\BoardGuard
node scripts/model-review.mjs case-01   # 其余案例替换 case-01
```

公开的 [历史摘要](../logs/Doubao-2026-12-04.jsonl) 只保留模型版本、案例、验证结果、用量和源请求/响应摘要。原始请求响应与本机路径不再分发；`out/model/` 是使用者自行运行的本地产物，不提交仓库。

需要如实保留的一次重试：**case-03 首次调用返回 `404 ModelNotOpen`，错误消息中的 `%s` 未被替换；立即重跑通过**。日志中记录的是重跑成功结果，并在该行注明首次失败；不能把这次重试写成一次通过。

边界：这次只验证了 `Doubao-Seed-2.1-lite` 这一版本，不能外推到 Pro、Turbo 或其他快照。模型负责解释 finding 并提出最小修改建议；它可能复述报告数值或给出建议值，但最终判定与采纳仍由确定性代码复算，模型输出不直接进入报告。夹具只证明校验链路可用，不是模型实测证据。

## 与确定性内核的边界

模型看到的是审查结论，不是原始手册 PDF；它不能新增规则、修改限值或跳过证据。
即使模型建议"改阻值"，也必须再由 `DRIVER_ABS_MAX` / `PULLUP_OVERVOLTAGE` 等规则复算并通过，才可能进入修复流程。
