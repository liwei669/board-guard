# 板前哨 BoardGuard

投板前的电路调查与有界修复工具。读取嘉立创EDA专业版真实工程，以原生连接、器件手册和明确工况核验问题；证据不足时保留待确认。模型可以选择调查路径，最终结论由程序核验。

[部署、接入与样例验证](docs/deployment.md) · [English](README.en.md) · [安装速查](INSTALL.md) · [公开内容与隐私边界](docs/privacy.md)

## 从这里开始

Windows 10/11、Node.js 22+；真实工程检查另需嘉立创EDA专业版，本项目实测 4.1.126。零运行时依赖，无需 `npm install`。离线样例不需要 EDA 或模型密钥。

```powershell
# 从包含 package.json 的目录执行
node scripts/agent-bridge.mjs info
node scripts/replay-demo.mjs
node scripts/check-detection.mjs
node scripts/run-regressions.mjs
node scripts/privacy-check.mjs
```

v0.4.0 共有 255 项正式回归；不分发厂商 PDF 的公开源码预期为 **254 通过、1 项手册副本检查明确跳过、0 失败**。`check-detection` 应为 **7/7**。这些是已有样例的回归结果，不是陌生板准确率。完整步骤、下载摘要校验和每条命令的预期结果见 [部署指南](docs/deployment.md)。

## 审查真实工程

保留 `.eprj3` 与同级 `sch/`、`pcb/` 等完整目录。调查入口先复制完整工程，只在副本上启动 EDA，最后核对原件前后摘要。

```powershell
node scripts/diagnose.mjs 'C:\Boards\controller\controller.eprj3'

# 已核实电源与接口工况时提供配置
node scripts/diagnose.mjs 'C:\Boards\controller\controller.eprj3' --config 'C:\Boards\controller.config.json'

# 使用仓库内公开演示工程验证本机 EDA 链路
node scripts/diagnose.mjs 'samples/real-projects/intercom/嘉立创工程.eprj3' --config configs/intercom.config.json
```

输出为 `diagnosis.md`、`diagnosis.json`、`config-draft.json`；真实工程另有 `native/` 原生 DRC/网表和 `project/` 副本。配置草稿中的网名电压线索尚未被接受，不要直接当作真实工况。

| 退出码 | 含义 |
|---|---|
| 0 | 本次支持范围通过；仍需检查覆盖范围 |
| 1 | 输入、环境或执行失败 |
| 2 | 检出规则风险、约束问题或原生问题 |
| 3 | 资料、工作条件或检查完整性需要确认 |

公开对讲机样例为 46 器件、34 网络。本次调查实测：原理图/PCB DRC 均为 0，连接差异 0；约束问题 0、规则风险 0、待确认 19，退出 3。待确认是资料缺口，不能解释为 19 处电路缺陷，也不能因为零发现就判整板正确。

## 已实现的能力

- 完整连接图：查器件和全部引脚，分页查网络，跨电阻追踪，读取已有手册参数并核验约束。
- 十二条已实现规则：上拉过压、使能悬空、使能被下拉锁死、收发器使能硬接无效电平、转换器方向脚接反、栅极默认导通、I²C 地址冲突、I²C 缺上拉、输入超过绝对上限、输入高电平不足、声明模式下供电无源、延时电容未接参考地。合法配置名称由 `node scripts/agent-bridge.mjs list-rules` 返回。
- 原生检查：通过本机 EDA 执行原理图/PCB DRC、导出两侧网表，并比较逐脚连接；导出或图页缺失时不放行。
- 接口连接要求：从调用方提供、具有来源的 `connectionContracts` 核对连接意图；没有接口依据时不猜接线是否正确。
- 有界修复：默认只出方案，显式批准后只改副本；保存、关闭、重开、检查闸门，失败恢复并核对摘要。当前只实现上拉电源轨与 I²C 地址冲突两个提案族。
- 批量与 CI：支持批量清单、离线回归和确定的退出码。原生 EDA 需安装客户端的 Windows 执行环境，托管 CI 不宣称已完成真实工程验证。
- 可选模型调查：模型选择只读工具、调查疑点；阈值来自已核实 profile，连接要求来自接口契约，候选不会自动变成已确认问题。

核验结果与规则风险可能指向同一根因，不能相加当独立缺陷数。更多语义与限制见 [调查指南](docs/autonomous-diagnosis.md)。

## 接入 Agent

支持 MCP 的宿主启动本地 stdio 服务：

```powershell
node scripts/mcp-server.mjs
```

服务暴露九个只读工具：版本、案例、规则、案例验证、提示词、原生审查、建立调查会话、调查查询、关闭调查。没有 MCP 写回工具。宿主的 command、args 使用 Node 与脚本绝对路径；具体配置生成命令、Codex TOML 示例与真实调用验收见 [部署指南第 5 节](docs/deployment.md#5-接入已有-agentmcp-或命令行二选一)。

可直接交给宿主的验证请求：

> 实际调用 BoardGuard 的 info、list_cases、check_case，caseId 为 case-01。展示工具返回的版本、案例数、status 和 exitCode。然后使用调查工具查询演示网表 U1 的 18 脚，并调用 verify_constraint 核实输入上限；保留证据 ID，完成后关闭会话。只读验证，不执行修复。

不支持 MCP 时用 JSON 桥接入口：

```powershell
node scripts/agent-bridge.mjs info
node scripts/agent-bridge.mjs list-cases
node scripts/agent-bridge.mjs check-case case-01
node scripts/agent-bridge.mjs review-project 'C:\Boards\controller\controller.eprj3' 'C:\Boards\controller.config.json' out/agent-review
```

桥接入口 stdout 为一个 JSON 文档，诊断在 stderr。协议测试通过不等于每家宿主完成实测，登记口径见 [宿主接入记录](docs/integration/agent-hosts.md)。

## 样例怎么验证

```powershell
node scripts/replay-demo.mjs
node scripts/verify-demo.mjs
node scripts/check-case.mjs case-01
node scripts/check-detection.mjs
```

`replay-demo` 复演故障、修复后、缺失电压三个场景；`verify-demo` 复核 25 份演示证据与唯一目标引脚变化。`check-case` 将诊断和既有预期比较，`PASSED` 表示找到了预期问题，不表示故障板正常。`check-detection` 验证独立作者声明的位置，包括 PCB 连接差异和间距违规。

固定案例为 case-01、02、03、04、06、07、08，以 `list-cases` 为准。定位验证另覆盖 case-05、09、10 和未布线布局工程。这些是公开案例，答案用于回归，不作为未见过的盲测材料。

公开源码仅保留演示与验证必需工程。账户所有者标识和本机路径已脱敏；变更的证据与样例清单明确记录原始摘要、公开摘要和原因，不再声称脱敏副本与原始交付逐字节相同。电路图元与引脚网络不因脱敏而改变。

| 故障片段 | 修复后片段 |
|---|---|
| ![公开上拉演示的故障连接](docs/demo/before.png) | ![公开上拉演示的修复连接](docs/demo/after.png) |

以上为原生电路导出图。公开图中没有桌面账户、终端路径或登录信息；原生项目和前后网表位于 `docs/demo/`。

## 修复：先生成方案，再明确批准

```powershell
node scripts/agent-run.mjs 'C:\Boards\controller\controller.eprj3' 'C:\Boards\controller.config.json' --out out/agent-run/example

# 阅读 repair-plan.md 后才执行；摘要不符的过期方案会被拒绝
node scripts/agent-run.mjs 'C:\Boards\controller\controller.eprj3' 'C:\Boards\controller.config.json' --out out/agent-run/example --apply out/agent-run/example/repair-plan.json
```

方案绑定方案内容、原件、配置、profile 和运行代码摘要。每步经过目标消失、无新电气发现、引脚差异符合预期、原理图 DRC、PCB DRC、PCB 差异六项检查；保存、重开或复检异常包含在恢复事务内。

原生演示已完成一次单步修复与保存后异常恢复验证；连续两步均成功的真实闭环尚未完成。PCB 不自动同步，保留电气修改也不能据此直接投板。机制与记录见 [有界修复](docs/integration/agent-loop.md) 和 [当前验证汇总](docs/validation.md)。

## 可选模型与分享

默认本地核验不发起模型请求。明确指定 `diagnose --provider` 后，所选端点会接收器件清单、网络名称、配置和查询结果；不发送原生文件、PDF 或凭据。MCP 宿主如何处理返回内容取决于宿主自身设置。

豆包与 DeepSeek 的历史模型解释测试已归档为脱敏摘要，不能替代新版自主调查的真实模型验证。模型配置、工具调用验收与隐藏输入密钥的示例见 [部署指南第 7 节](docs/deployment.md#7-可选让-boardguard-自己调用模型)。

```powershell
node scripts/collect-report.mjs out/agent-run/example
```

默认分享包仅含状态、计数与摘要；`--full-evidence` 和 `--include-project` 分开选择。分享前检查内容。运行目录、凭据、内部计划和未批准工程不进入公开仓库；公开范围与再发布约束见 [隐私说明](docs/privacy.md)。

## 边界与验证资料

未知器件不会自动获得可信参数；网名不是实测电压；连接图不是实物导通测量；固件状态、隔离/负电源、动态驱动、热、RF/EMC 和实物焊接不在当前证明范围。零发现不是整板正确或安全认证。

- [当前验证与不确定项](docs/validation.md)
- [v0.4.0 原生检查与恢复记录](docs/integration/2026-12-05-autonomous-diagnosis.md)
- [布局与 PCB 检查](docs/integration/pcb-review.md)
- [器件手册来源和参数摘要](docs/datasheets/README.md)
- [发布说明](docs/releases/v0.4.0.md)

源码按 Apache-2.0 发布，见 [LICENSE](LICENSE)。厂商 PDF 不属于代码许可，公开分发不包含这些副本；第三方器件资料和项目来源按各自授权处理。
