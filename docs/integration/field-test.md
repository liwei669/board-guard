# 外场测试：在朋友的电脑上跑真实多步修复（不用远程控制）

日期：2026-12-05。目的：在**第二台机器**上产出真实多步连续修复与指标数据，同时不在本机执行有风险的 EDA 写回。

原则：**代码在他电脑本地跑，我们只收报告**。不共享屏幕、不装远控、不碰他的原工程——`agent-run` 自己把工程复制到 `out/` 再写，原目录逐文件哈希对账。远程控制（TeamViewer/ToDesk/Tailscale+SSH）只在本地跑不通时才考虑，且优先用隔离虚拟机。

## 0. 分工

| 谁 | 做什么 |
|---|---|
| 我们 | 给出**同一个 commit**、预检命令、每块板的运行命令与验收字段；收到报告后跑本地复算、登记指标 |
| 朋友 | 装环境 → 预检 → 只对**副本**跑 `agent-run` → 回传 `agent-run.json`/`.md` + 预检 JSON + 版本信息 |

## 1. 他那边要准备什么

- Windows 10/11 x64（仓库现有实测都在 Windows）
- **嘉立创EDA专业版 4.1.126**（与仓库记录一致；版本不同可以跑，但报告里必须写实际版本，结果不可直接对比）
- **Node.js ≥ 22**、git
- 克隆仓库并切到我们给的 commit，**记录 `git rev-parse HEAD`**：
  ```powershell
  git clone https://github.com/liwei669/board-guard.git
  cd board-guard
  git checkout <我们给的 hash>
  ```
- 测试用工程：**只给副本**。原工程保持不动，测试前记下路径与清单哈希（预检会打）。

## 2. 跑之前：一条命令预检

```powershell
node scripts/preflight.mjs `
  --project "<副本工程>.eprj3" `
  --config "configs/<板>.json" `
  --out "out/agent-run/field-01" `
  --json
```

检查项：Node 版本、仓库核心文件、git HEAD/工作区是否干净、`lceda-pro.exe` 是否存在及版本、工程清单 SHA-256、配置 JSON 是否合法、输出目录可写与磁盘余量、模型 key（可选，不影响确定性审查）。

退出码 `0` 通过 / `1` 有失败项。**把 `--json` 输出原样回传**，这是对齐环境的凭据。

## 3. 真实多步修复怎么跑

机制已经在仓库里：`--max-steps` 默认 3，每一步都是

```
audit → 取确定性候选 → 快照 → 在副本上改一个引脚的网络 → 重开工程复检
      → 六项闸门（目标消失 / 无新发现 / 网表差异恰为预期 / 原理图 DRC 不增 / PCB DRC 不增 / PCB 新差异仅在预期引脚）
      → 不过就回滚到该步快照；过了才进入下一步，下一步基于新状态重新 audit
```

```powershell
node scripts/agent-run.mjs "<副本工程>.eprj3" "configs/<板>.json" `
  --out "out/agent-run/field-01"
# 默认只出方案；让他先看 out/agent-run/field-01/repair-plan.md，
# 他明确同意后再执行：
node scripts/agent-run.mjs "<副本工程>.eprj3" "configs/<板>.json" `
  --out "out/agent-run/field-01" --apply "out/agent-run/field-01/repair-plan.json"
```

**能不能跑出 ≥2 步，取决于板上有没有 ≥2 个「内核给出确定性提案」的发现。** 目前真实板上天然最多只有 1 个，所以：

- 如果他的样例本身有 2 个（比如两处上拉过压、或一处上拉 + 一处 I²C 地址冲突）→ 直接跑，这是最干净的证据；
- 如果只有 1 个 → 需要一块**「真实工程 + 人为注入第二缺陷」的副本**，报告里必须写成「注入变体」，不能写成天然双缺陷。注入方式：在副本上用 EDA 手工把第二个上拉电阻的电源脚改成 5 V（或把第二个 I²C 器件的地址脚从 GND 改到 VCC），保存后记录改动前后清单哈希；注入脚本等拿到他的样例结构后再补。

### 判定「多步成功」看这些字段（`out/agent-run/field-01/agent-run.json`）

| 字段 | 要求 |
|---|---|
| `autonomy.stepsTaken` | **≥ 2** |
| `autonomy.stepsAccepted` | **≥ 2**（与 stepsTaken 一致最好） |
| `steps[].gate.checks` | 每一步六项全 `ok: true` |
| `steps[].netlistDelta` | 每步恰好是提案里那一个引脚的网变 |
| `originalUnchanged` | `true`（原工程逐文件哈希一致） |
| `final.findings` | 比 `initial.findings` 少 2（或按步数减少） |
| `stopReason` / `exitCode` | `SOLVED`/0 或 `PARTIAL`/2 都算诚实结果，取决于剩余问题；不要求全清零 |

## 4. 回传清单（不要传原工程）

**先打包**：`node scripts/collect-report.mjs out/agent-run/field-01 --out out/reports` → 得到 `boardguard-report-*.zip`（默认不含工程副本与快照，只有几十 KB）+ 终端打印的 zip SHA-256；传不了文件就把同目录 `REPORT.md` 全文贴回。

1. `preflight --json` 输出
2. `out/agent-run/field-01/agent-run.json` 和 `agent-run.md`
3. `git rev-parse HEAD`、嘉立创EDA 版本、Node 版本、Windows 版本
4. 控制台完整输出（有崩溃时尤其要：退出码、`0xC0000005`、卡在哪个会话）
5. 是否同意回传 `out/` 里的工程副本 zip（含他的设计内容，需他明确同意；不同意就只给 JSON/MD，指标仍可算）

## 5. 安全规则

- **只跑副本**；`agent-run` 会把工程复制到 `out/agent-run/<id>/project/` 再改，原目录不被写。
- EDA 崩溃/僵尸会话：`node scripts/eda-sessions.mjs`（只查）或 `node scripts/eda-sessions.mjs --clean`（清僵尸槽，不动正常窗口）。不要直接 `taskkill lceda-pro.exe`，会关掉他正在编辑的工程。
- 仓库里的 `samples/`、`docs/demo/` 是归档证据，**不要拿它们做外场写回**；要测就先复制到 `out/` 或他自己的目录。
- 每块板跑完先看 `originalUnchanged`，`false` 立刻停手并回传报告。

## 6. 指标采集（成功率 / 误报率）

口径先定死，再收数据；每个数字都带分母、日期、机器：

| 指标 | 定义 | 当前状态 |
|---|---|---|
| 检出率 | 被检出的已知/注入缺陷数 ÷ 已知/注入缺陷总数（按「器件+引脚+网络」匹配） | 7 个案例的期望 finding 全中；真实板尚无用例级标注 |
| 误报率（干净板） | 干净板上报出的 finding 数 ÷ 该板确定性检查次数；同时报「每块板发现数」 | 5 块真实板 / 227 器件 / 20 个已建模器件 / 72 次检查 / **0 命中**（窄口径） |
| 修复成功率 | 被保留的自动修复步数 ÷ 尝试的候选数（按提案族分开报） | 2 个候选 / 2 步保留（上拉族 1/1、I²C 地址族 1/1） |
| 多步成功率 | 有 ≥2 步保留的板数 ÷ 有 ≥2 个候选的板数 | **0 / 0（待外场）** |

外场每块板建一行（可直接当 CSV 表头）：

```csv
date,board_id,source,devices,modelled,clean,injected_defects,detected_defects,findings,candidates,steps_taken,steps_accepted,gates_all_ok,drc_before,drc_after,original_unchanged,runner,machine,eda_version,head
```

填完回传，我们这边用同一份脚本复算，数字对不上以 `agent-run.json` 为准。**提高成功率的方向**：扩提案族（EN 悬空、电平转换方向脚、跨域驱动），但每一族必须先在离线测试里 100% 精确、再上真实板，不靠放宽闸门换数字。

## 7. 如果他要用 Agent 宿主接入（而不是 CLI）

确定性审查与修复**不需要模型 key**；要演示「AI Agent 接入」，让宿主启动 MCP：

```powershell
node scripts/mcp-server.mjs        # stdio MCP，工具清单与宿主配置见 docs/integration/agent-hosts.md
```

DSH / Codex / Claude Code / WorkBuddy 的接入口径和「协议层 vs 宿主层」区别见 [agent-hosts.md](agent-hosts.md)。模型厂商用自己的 key，任何 OpenAI 兼容端点都行，先用 `node scripts/model-review.mjs --probe --provider custom` 验证，见 [../model/providers.md](../model/providers.md) §2.6。