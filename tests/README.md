# 测试

v0.4.0 用 `npm test` 固定选择 `tests/*.test.mjs`，防止 out/ 探针抬高计数。当前回归、真实 EDA、模型 mock 与未完成的真实模型验证分别记录在 [本轮记录](../docs/integration/2026-12-05-autonomous-diagnosis.md)；下方 154/195 项保留为历史。新增覆盖全图 scope、未知驱动弃权、原生检查完整性、事务恢复、参数语义、极性、工具调查、会话隔离、模型证据校验和分享摘要隐私。

目标：用固定样例与固定脚本，证明"审得准、改得对、结果可复验"。

## 目录约定

```
tests/
  cases/       七份 JSON 清单：输入、配置、预期文件与来源声明
  expected/    预期的 JSON 输出，用于回归比对
  audit.test.mjs  Node 原生回归测试；不依赖 Python
  model.test.mjs  模型客户端、提示词与输出校验
  model-providers.test.mjs  厂商接入表、环境变量解析与任意 OpenAI 兼容端点（本机 mock）
  repair-plan.test.mjs  修复方案生成、工程/配置摘要、过期方案拒绝、证据表与规则修改意见
  gate-integrity.test.mjs  闸门完整性：缺 DRC 数据、新增 DRC 违规、新增待确认一律拒绝
  agent-tools.test.mjs  MCP / CLI Agent 工具契约
  pcb-diff.test.mjs    原理图 / PCB 网表连通性差异
  layout-audit.test.mjs 离线 .epcb2 布局审查
  independent-samples.test.mjs 独立交付样例的逐字节校验与定位命中门
  agent-loop.test.mjs  有界自主修复闭环的纯逻辑（候选匹配、I²C 地址提案匹配、网表差异、六项闸门、报告行）
  agent-batch.test.mjs 批量审查的纯汇总逻辑（计数提取、结论分类、最坏一块退出码）
  detection/cases.json  定位命中门（只判声明位置是否被检出）的案例声明
samples/
  faults/      故障样例（人为注入明确错误）
  clean/       正常样例（不应报错）
  holdout/     独立测试集，不参与调试
```

## 指标口径

- 检出率 = 正确检出的注入错误数 / 注入错误总数
- 误报率 = 正常样例中被报出的问题数 / 正常样例总数
- 修复成功率 = 修复后可打开且 `verify` 无新增问题的案例数 / 尝试修复的案例数

## 状态

当前 `node --test` **195 项**回归（含 `ENABLE_FLOATING`、`ENABLE_HELD_LOW`、`I2C_ADDRESS_CONFLICT`、`I2C_PULLUP_MISSING`、`DRIVER_ABS_MAX`、`DRIVER_VIH_MIN`、`TRANSLATOR_DIRECTION_STRAPPED`、`POWER_RAIL_UNREACHABLE`、`ENABLE_DELAY_CAP_MISWIRED`、P 沟道栅极默认导通、音频输入绝对上限、器件 profile 的手册副本 SHA-256 对账、`reviewScope`、器件族与跨域回归、网表与规则守卫、原理图/PCB 连通性差异（`tests/pcb-diff.test.mjs`）、**网表差异归因 10 项**（`tests/netlist-diff-classify.test.mjs`：同名/改名映射、两极脚序、位号变更、多出焊盘、仅 PCB 接脚，以及合并网络与挪脚必须报残余）、**有界修复闭环 19 项**（`tests/agent-loop.test.mjs`：候选匹配含电阻路径与 I²C 地址脚、I²C 提案按总线+地址匹配与三种错配拒绝、过期提案拒绝、`pinNetDelta`、六项闸门通过/五种失败变体/`allowedPins`/地址脚改接、报告行、`findingKey`（含多器件 key）、`findingLocation`）、离线布局审查与位号映射、独立交付样例校验，批量审查汇总与退出码契约，通用 OpenAI 兼容端点适配（mock 端点：标准请求/响应、401、非 JSON、厂商私有开关 opt-in），、**修复方案与人工确认 6 项**（`tests/repair-plan.test.mjs`）、**闸门完整性 3 项**（`tests/gate-integrity.test.mjs`），以及 MCP `initialize` / `tools/list` / `tools/call` 与 CLI 桥契约）。
`node scripts/replay-demo.mjs` 复演 3 个子场景（故障、实际修复后、缺失电压），
这些不是“三类业务规则均实现”的证明；每条规则按案例 `config.json` 的 `rules` 逐条声明。
`node scripts/verify-demo.mjs` 核验真实证据摘要和唯一目标引脚变化。

`reviewScope` 让真实复杂板只审已建模的器件：范围外器件不计入 `unverified`，但会写进 `coverage.skippedComponents` 与 `limitation`。`check-case` 允许在预期文件里用 `coverage` 固定审查规模（如 `{"coverage":{"reviewedComponents":5}}`），缩范围不能把失败案例变绿；缩过范围却没声明覆盖的案例直接判失败。默认不写 `reviewScope` 时仍是整板审查。

器件族识别（`src/families.mjs`）只回答“这是电阻/电容/连接器”，不产生电气结论；有电气限值的器件才进 `coverage.modelledComponents`，其余列在 `familyOnlyComponents`。整板没有 profile 时返回 `NO_MODELLED_COMPONENTS`，不会因为都认出来就判通过。

真实工程接入用 `node scripts/review-project.mjs <工程.eprj3> <config.json> [输出目录]`：打开 → 真实 DRC → 导网表 → PCB DRC / 网表一致性 → 离线布局审查 → 写 `.review.json` / `.review.md`。**网表按原理图文档导出，不是按工程导出**：工程有多份原理图时，脚本逐份导出、审器件最多的一份，其余写进 `eda.schematics`；有器件的其它原理图会把结论降为待确认。所有网表都为空时直接报错退出，不会在空网表上判通过。实测记录见 `docs/integration/2026-12-04-intercom.md` 与 `docs/integration/pcb-review.md`。

30 故障 + 20 正常与独立测试集仍是目标；批量业务评测、检出率、误报率与修复成功率报告尚未完成，不发布替代数字。

## 当前四个业务案例

| 命令 | 当前结果 | 原因 |
|---|---|---|
| `node scripts/check-case.mjs case-01` | 退出 0，匹配预期 | 受控上拉过压规则 |
| `node scripts/check-case.mjs case-02` | 退出 0，匹配预期 | 真实片段 U1.EN 悬空，命中 `ENABLE_FLOATING` |
| `node scripts/check-case.mjs case-03` | 退出 0，匹配预期 | 人工地址冲突样例，命中 `I2C_ADDRESS_CONFLICT`（0x48） |
| `node scripts/check-case.mjs case-04` | 退出 0，匹配预期 | 真实对讲机工程抽取片段，命中 `DRIVER_ABS_MAX`（PD_RF 4.545 V > 4.1 V） |

`tests/expected/` 是规范预期，不能为了让测试变绿而改成“没有诊断也算通过”。
四条案例的原始命令输出（含此前的未通过记录）在 `docs/demo/business-cases-2026-12-03.jsonl`；case-04 的来源与假设在 `samples/case-04/provenance.json`。










## 两道门

- **整板可信门** `node scripts/check-case.mjs <case-id>`：期望命中 + 无多余发现 + `unverified` 为空 + 覆盖一致。当前 7 个案例（case-01…04 拟合案例 + case-06…08 外部独立交付案例）。
- **定位命中门** `node scripts/check-detection.mjs`：只判独立作者声明的位置有没有被当前检测路径报出来；允许逐条声明 `unverified` 代码（如 case-05 的 `REPAIR_REQUIRES_REVIEW`），7 个案例/工程全部通过。案例声明在 `tests/detection/cases.json`，逻辑在 `src/detection.mjs`。
- 两门分工与每例证据见 `docs/samples/independent-validation-2026-12-04.md`：没有通过修改样例或放宽 `unverified` 门槛来制造通过。
