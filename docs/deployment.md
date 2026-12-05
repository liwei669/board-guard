# BoardGuard v0.4.0：部署、接入与样例验证

适用于拿到 BoardGuard 后第一次使用的用户。以下命令按 **Windows 10/11 + PowerShell** 编写，基线为 **v0.4.0**，命令从包含 `package.json` 的项目根目录执行。无需编程经验，不必先配置模型密钥。

建议顺序：**获取源码 → 离线样例 → 安装 EDA 并检查真实工程 → 接入 Agent → 审查自己的板子**。先用本地检查验通链路，再选用模型调查或修复。

快速定位：[获取固定版本](#2-获取固定版本) · [验证样例](#3-先验证样例不用-eda不用密钥) · [真实工程](#4-安装-eda验证真实工程链路) · [Agent 接入](#5-接入已有-agentmcp-或命令行二选一) · [自己的板子](#6-审查自己的板子) · [可选模型](#7-可选让-boardguard-自己调用模型) · [结果与修复](#8-读结果生成方案与分享) · [常见问题](#9-常见问题)。

## 1. 准备哪些软件

| 想做什么 | 需要什么 | 不需要什么 |
|---|---|---|
| 运行保存的网表、验证样例与回归 | Node.js 22 或更新版本、BoardGuard 源码 | EDA、模型密钥 |
| 打开 `.eprj3`、跑原生 DRC、核对原理图/PCB | 上述环境 + 嘉立创EDA专业版；本项目实测版本 4.1.126 | 模型密钥 |
| 让现有 Agent 调用调查工具 | 上述环境 + 支持本地 MCP stdio 或命令行的宿主 | 额外的 BoardGuard 模型密钥；可使用宿主已有模型 |
| 让 BoardGuard 自己调用模型调查 | 支持工具调用的 Chat Completions 兼容端点、模型名、自己的密钥 | Agent 宿主 |
| 生成修复方案 | 完整工程、配置、EDA | 模型密钥 |

Node.js 从 <https://nodejs.org/> 获取，嘉立创EDA专业版从 <https://pro.lceda.cn/> 获取。安装后重新打开 PowerShell，确认：

```powershell
node --version
```

主版本应不小于 22。项目零运行时依赖，**不必执行 `npm install`**。离线样例可以在没有 EDA 的环境下运行；真实工程链路当前以 Windows 为实测平台。

## 2. 获取固定版本

### 方式 A：下载发布包，无需 Git

下面下载到当前用户目录，校验后解压。目标目录应为新目录；已有同名目录时使用其他目录名，避免覆盖已有工程。

```powershell
$boardguardHome = Join-Path $env:USERPROFILE 'BoardGuard'
New-Item -ItemType Directory -Force -Path $boardguardHome | Out-Null
$boardguardZip = Join-Path $boardguardHome 'boardguard-v0.4.0-source.zip'

Invoke-WebRequest -Uri 'https://github.com/liwei669/board-guard/releases/download/v0.4.0/boardguard-v0.4.0-source.zip' -OutFile $boardguardZip

$boardguardSums = Join-Path $boardguardHome 'SHA256SUMS-v0.4.0.txt'
Invoke-WebRequest -Uri 'https://github.com/liwei669/board-guard/releases/download/v0.4.0/SHA256SUMS-v0.4.0.txt' -OutFile $boardguardSums
$boardguardChecksumLine = @(Get-Content -LiteralPath $boardguardSums | Where-Object { $_ -match '^[0-9a-f]{64}  boardguard-v0\.4\.0-source\.zip$' })
if ($boardguardChecksumLine.Count -ne 1) { throw '校验清单格式不符' }
$boardguardExpected = $boardguardChecksumLine[0].Substring(0,64)
$boardguardActual = (Get-FileHash -LiteralPath $boardguardZip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($boardguardActual -ne $boardguardExpected) { throw '下载文件摘要不符，请重新下载，不要继续解压' }

Expand-Archive -LiteralPath $boardguardZip -DestinationPath $boardguardHome
Set-Location (Join-Path $boardguardHome 'boardguard-v0.4.0')
```

也可从 [v0.4.0 发布页](https://github.com/liwei669/board-guard/releases/tag/v0.4.0) 手动下载 `boardguard-v0.4.0-source.zip` 与 `SHA256SUMS-v0.4.0.txt`。解压后进入 `boardguard-v0.4.0`，该目录内应直接包含 `package.json`、`scripts/`、`src/`、`profiles/`、`samples/` 和 `tests/`。

公开 Git 与发布包均不含厂商手册 PDF；保留来源和摘要索引 `docs/datasheets/sources.json`。这不影响离线规则与样例运行，手册归档副本检查会明确跳过一项。

### 方式 B：用 Git 获取同一标签

已安装 Git 时可选择：

```powershell
$boardguardGitDir = Join-Path $env:USERPROFILE 'BoardGuard\boardguard-v0.4.0-git'
git clone --branch v0.4.0 --depth 1 https://github.com/liwei669/board-guard.git $boardguardGitDir
if ($LASTEXITCODE -ne 0) { throw '源码获取失败' }
Set-Location $boardguardGitDir
git rev-parse HEAD
```

公开历史经过隐私清理，提交摘要会变化；以下载包校验文件和当前标签指向为准，不使用清理前的提交摘要。克隆和发布 ZIP 的目录名、手册归档内容不同，功能入口相同；不要把 `main` 的未来测试数量当作此标签的预期值。

2026-12-05 的隐私维护已替换包含内部材料的旧下载包，并清理 Git 历史。此前克隆过该仓库的用户应保留自己的本地改动，在新目录重新克隆；不要把清理前的历史再次合并或推回公共仓库。

### 确认进入了正确目录

```powershell
Test-Path .\package.json
node scripts/agent-bridge.mjs info
```

预期第一条输出 `True`；第二条输出 JSON，包含 `version: "0.4.0"`、`cases: 7`、`rules: 12`、`transport: ["cli-json", "mcp-stdio"]`。

## 3. 先验证样例，不用 EDA、不用密钥

### 3.1 最小演示：有问题、已修复、证据不足

```powershell
node scripts/replay-demo.mjs
if ($LASTEXITCODE -ne 0) { throw '演示复演失败' }

node scripts/verify-demo.mjs
if ($LASTEXITCODE -ne 0) { throw '演示证据校验失败' }
```

第一条应依次输出 `ISSUES_FOUND`、`SUPPORTED_RULE_PASSED`、`REVIEW_REQUIRED`，并报告 3 个场景通过、前后只有 1 个目标引脚变化。第二条应返回 `EVIDENCE_REPLAY_VERIFIED`、`checkedEvidenceFiles: 25`、`reopenedNetlistMatches: true`。结果分别保存在 `out/replay-results.json` 和终端输出中。

这些命令重算的是归档网表和证据哈希，**没有重新启动 EDA 或执行一次真实修复**。

### 3.2 单个案例与全部固定案例

```powershell
node scripts/check-case.mjs case-01
```

预期 `status: "PASSED"`，进程退出码 0，结果在 `out/cases/case-01.result.json`。这里的 **PASSED 表示“找到了预期的问题，且对比符合该案例声明”**；`case-01` 本身是故障样例，不能解释为板子无缺陷。

运行全部 7 个固定案例：

```powershell
$boardguardCases = @('case-01','case-02','case-03','case-04','case-06','case-07','case-08')
foreach ($boardguardCase in $boardguardCases) {
    $boardguardResult = node scripts/check-case.mjs $boardguardCase | ConvertFrom-Json
    $boardguardExit = $LASTEXITCODE
    if ($boardguardExit -ne 0 -or $boardguardResult.status -ne 'PASSED') {
        throw "$boardguardCase 验证失败，查看 out/cases/ 对应结果"
    }
    Write-Host "$boardguardCase PASSED"
}
```

这 7 个案例不是连续的 `case-01…07`。以 `node scripts/agent-bridge.mjs list-cases` 返回的清单为准。

### 3.3 验证独立样例的缺陷位置，包括 PCB

```powershell
node scripts/check-detection.mjs
if ($LASTEXITCODE -ne 0) { throw '定位验证失败' }
```

v0.4.0 预期 `7/7 通过`，明细在 `out/detection/results.json`。该命令使用保存的真实导出与 DRC 记录，不启动 EDA。

| 条目 | 核对的内容 |
|---|---|
| case-05 | 上拉支路影响的 `IC501.12` |
| case-06 | 收发器接收使能 `IC610.2` |
| case-07 | I²C 地址脚 `IC711.4` |
| case-08 | 电平转换方向脚 `IC810.5` |
| case-09 | `C901.1` 的原理图/PCB 连接差异 |
| case-10 | 保存的 `Safe Spacing` 走线与 SMD 焊盘间距违规 |
| layout-optimizable | 未布线工程的 `No Connection` 原生检查记录 |

这是“声明位置是否命中”的门槛。`case-05` 可带待确认，`case-09` 的一个根因可对应多条引脚差异；布局样例本来就有未连接违规。`PASSED` 不表示这些板子能投板，也不表示刚刚完成了原生 EDA 检查。

### 3.4 回归测试

```powershell
node scripts/run-regressions.mjs
if ($LASTEXITCODE -ne 0) { throw '回归失败' }
```

有 npm 时等价于 `npm test`。使用明确选择正式测试文件的入口，避免工作目录里其他实验脚本影响统计。

| v0.4.0 分发方式 | 预期结果 |
|---|---|
| 公开 Git 标签源码（不含厂商 PDF） | 254 通过、0 失败、1 跳过 |
| 上述不带厂商 PDF 的发布 ZIP | 254 通过、0 失败、1 跳过 |

跳过项应是缺少厂商 PDF 归档副本的校验；其他跳过或任何失败都要查看具体输出。测试通过证明代码与已有案例符合预期，不是新板的准确率。

## 4. 安装 EDA，验证真实工程链路

### 4.1 指定 EDA 路径并做预检

默认安装位置为 `C:\Program Files\lceda-pro\lceda-pro.exe`。如果安装位置不同，把下一段第一行替换为真实路径；两个变量都设置，兼容审查与会话管理入口。

```powershell
$env:LCEDA_CLI = 'C:\Program Files\lceda-pro\lceda-pro.exe'
$env:LCEDA_PRO_EXE = $env:LCEDA_CLI

Test-Path -LiteralPath $env:LCEDA_CLI
node scripts/preflight.mjs --json
```

预期路径存在，JSON 中 `ok: true`、`eda-cli` 为 `pass`。ZIP 无 `.git`、没有传入工程或没有模型密钥时，可以有说明性条目；查看 `checks` 中实际失败项。**预检不会启动 EDA，`ok: true` 只证明前置条件，不证明能打开工程。**

环境变量只影响当前 PowerShell 和它启动的进程。Agent 从桌面启动时未必继承这些变量，MCP 配置中也应填写 EDA 路径，见第 5 节。

### 4.2 用自带完整对讲机工程做原生检查

```powershell
$boardguardRun = 'out/install-intercom-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
node scripts/diagnose.mjs 'samples/real-projects/intercom/嘉立创工程.eprj3' --config configs/intercom.config.json --out $boardguardRun
$boardguardExit = $LASTEXITCODE
Write-Host "诊断退出码：$boardguardExit；报告：$boardguardRun/diagnosis.md"
```

`diagnose` 复制完整工程后只打开副本，并核对原件前后摘要。首次原生检查可能需要几分钟；本入口原生导出等待上限为 420 秒。每次使用新输出目录，避免与运行中的任务冲突。

本机在 v0.4.0 + EDA 4.1.126 上复核的结果：

- `status: "REVIEW_REQUIRED"`、`exitCode: 3`、`mode: "LOCAL_ONLY"`、`originalUnchanged: true`。
- 46 个器件、34 个网络；已核实约束问题 0、规则风险 0、待确认 19。
- 原理图 DRC 0、PCB DRC 0、原理图/PCB 连接差异 0。

打开 `$boardguardRun/diagnosis.md` 阅读；`diagnosis.json` 中 `report.native` 和 `report.coverage` 提供详细检查结果。实际 EDA 版本、库与 profile 内容变化后，数量可能变化，应检查具体对象。

旧 `review-project` 的“0 发现 / 10 待确认”是另一入口的统计。新版调查增加了参数核验与资料缺口，不能要求它也固定为 10。退出 3 代表结果需要工程师补证据，**不是安装失败**。

### 4.3 验证真实故障工程

```powershell
$boardguardRun = 'out/install-fault-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
node scripts/diagnose.mjs 'docs/demo/before-project/boardguard-pullup-demo-20261203.eprj3' --config configs/demo.config.json --out $boardguardRun
```

预期退出 2，报告保留上拉接 5 V 影响 3.3 V IO 的证据。该演示片段有基线原生警告及空 PCB 限制，不要求整板状态通过。原生检查原文、导出网表在 `$boardguardRun/native/`，用于核对本机实际运行；不能用旧归档代替本次导出。

若希望使用传统审查 JSON，可通过会复制工程的桥接入口：

```powershell
node scripts/agent-bridge.mjs review-project 'samples/real-projects/intercom/嘉立创工程.eprj3' configs/intercom.config.json out/install-bridge
```

该入口输出一个 JSON 文档，并在输出目录内建立 `project/` 副本和 `review/` 报告。底层 `scripts/review-project.mjs` 是直接打开传入路径的低层入口；需要它时，先自行复制完整工程，再传副本路径。

## 5. 接入已有 Agent：MCP 或命令行二选一

### 5.1 MCP：本地 stdio 服务

在 Agent 的 MCP 设置里新增本地 stdio 服务。服务由宿主启动；不用另开服务器，不用端口，不用部署到云端。若手动运行 `node scripts/mcp-server.mjs` 后窗口无输出，是它在等待 MCP 输入。

从 **BoardGuard 根目录**运行下面一段，自动生成当前机器的 JSON 配置，避免手抄用户名与路径：

```powershell
$boardguardRoot = (Get-Location).Path
$boardguardNode = (Get-Command node).Source
$boardguardEda = if ($env:LCEDA_CLI) { $env:LCEDA_CLI } else { 'C:\Program Files\lceda-pro\lceda-pro.exe' }
@{
    mcpServers = @{
        boardguard = @{
            command = $boardguardNode
            args = @((Join-Path $boardguardRoot 'scripts\mcp-server.mjs'))
            env = @{ LCEDA_CLI = $boardguardEda; LCEDA_PRO_EXE = $boardguardEda }
        }
    }
} | ConvertTo-Json -Depth 6
```

将输出合并进宿主的 MCP 配置，保留已有服务。JSON 类宿主通常使用 `mcpServers`；其他宿主按其配置格式填入相同的 **command、args、env**。使用宿主当前版本的 MCP 配置入口，保存后重新连接服务。

Codex 的用户级配置默认为 `%USERPROFILE%\.codex\config.toml`。在该文件合并下面的 TOML 条目，路径替换为上面实际输出，保留其他配置：

```toml
[mcp_servers.boardguard]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\Users\YOUR_NAME\BoardGuard\boardguard-v0.4.0\scripts\mcp-server.mjs']

[mcp_servers.boardguard.env]
LCEDA_CLI = 'C:\Program Files\lceda-pro\lceda-pro.exe'
LCEDA_PRO_EXE = 'C:\Program Files\lceda-pro\lceda-pro.exe'
```

BoardGuard 路径以实际安装目录为准；Node 路径以 `(Get-Command node).Source` 为准。Codex 的配置位置和加载方式参见 [官方 MCP 文档](https://developers.openai.com/codex/mcp/)。

v0.4.0 提供 **9 个只读工具**：

| 工具 | 用途 |
|---|---|
| `boardguard_info` | 版本、案例数、规则数 |
| `boardguard_list_cases` | 固定案例清单 |
| `boardguard_list_rules` | 规则清单 |
| `boardguard_check_case` | 对照案例预期验证 |
| `boardguard_print_prompt` | 生成已有案例的模型解释提示词 |
| `boardguard_review_project` | 复制完整工程后运行传统原生审查 |
| `boardguard_start_diagnosis` | 加载工程副本或原生网表，建立调查会话 |
| `boardguard_diagnosis_query` | 查器件、网络、资料，并核验约束 |
| `boardguard_close_diagnosis` | 关闭驻留调查会话 |

MCP 没有修复写回工具。宿主显示的名称可能带服务前缀，以实际工具清单为准。

### 5.2 验证宿主真的调用了工具

先把下面的话交给宿主：

> 请实际调用 BoardGuard 的 info、list_cases 和 check_case，check_case 的 caseId 为 case-01。展示工具返回的版本、案例数、status、exitCode。只读验证，不执行修复，不以自然语言推测替代工具结果。

验收应看到真实调用记录：版本 `0.4.0`、案例数 7、`case-01` 的 `status: PASSED`、`exitCode: 0`。工具返回里仍有 1 条预期故障发现，这是正确结果。

再验证新版自主调查，可直接给宿主下面的请求，先把 `ROOT` 替换为实际安装根目录：

> 用 boardguard_start_diagnosis 加载 ROOT/docs/demo/before.netlist.json，config 使用 ROOT/configs/demo.config.json。使用返回的 sessionId 调 boardguard_diagnosis_query，先 inspect_component 查询 U1，再 trace_pin 查询 U1 的 18 脚，再 datasheet_evidence 查询 U1，最后 verify_constraint 核验 kind=input-limit、component=U1、pin=18。展示原生连接、手册依据与核验证据 ID。最后调用 boardguard_close_diagnosis。不要执行修复。

核心调用参数示例：

```json
{
  "sessionId": "替换为 start_diagnosis 的返回值",
  "tool": "verify_constraint",
  "arguments": { "kind": "input-limit", "component": "U1", "pin": "18" }
}
```

这个样例应得到 `verdict: "VIOLATED"`。`sessionId` 属于当前 MCP 进程，服务重启后需重新加载；闲置 30 分钟过期，最多 4 个驻留会话，每会话最多 500 次查询。

看到工具名、能启动服务、或本地协议测试通过，都不等于某家宿主已通过。应记录宿主名称、版本、日期、实际调用参数与返回。仅报告本机实际验过的结果。

### 5.3 不支持 MCP：使用 CLI JSON

能执行本机命令的宿主可以使用：

```powershell
node scripts/agent-bridge.mjs info
node scripts/agent-bridge.mjs list-cases
node scripts/agent-bridge.mjs check-case case-01
node scripts/agent-bridge.mjs review-project 'C:\Boards\controller\controller.eprj3' 'C:\Boards\controller.config.json' out/agent-review
```

桥接入口的 stdout 是单个 JSON 文档，错误说明在 stderr；宿主应解析 JSON 并读取退出码。桥接 CLI 的命令集是旧六个能力，没有与新版驻留调查会话对应的 CLI 子命令；需要一次完整诊断时调用 `scripts/diagnose.mjs`，需要逐步查询时使用 MCP。

从任意目录调用时，脚本、工程、配置、输出路径均使用绝对路径。最省事的方法是让宿主先进入 BoardGuard 根目录，再运行上面的命令。

## 6. 审查自己的板子

### 6.1 准备完整工程

保留工程完整文件夹，不能只拷贝 `.eprj3`：

```text
C:\Boards\controller\
  controller.eprj3
  sch\
  pcb\
  panel\             （原工程有就保留）
```

输出放在工程目录之外；例如 `BoardGuard/out/`。输入目录和输出目录不能互相包含。审查期间不要在另一窗口编辑同一输入工程；否则摘要变化会使本次结果无法绑定原件。

### 6.2 第一次可以不写配置

```powershell
node scripts/diagnose.mjs 'C:\Boards\controller\controller.eprj3'
```

终端会返回 `outputDir`。先读其中的 `diagnosis.md` 与 `config-draft.json`，了解识别到的器件、缺失供电声明与需要查手册的部分。

**配置草稿不是已核实事实。** 网名中出现 5V 或 3V3，只是未接受线索，不自动证明真实电压。未知型号也不会被模型猜成可信 profile。

### 6.3 补充真实工作条件

例如一块实际网名为 `GND`、`VDD_3V3`、`VBUS_5V` 的板子，可以在工程目录外建立 `C:\Boards\controller.config.json`：

```json
{
  "rails": { "GND": 0, "VDD_3V3": 3.3, "VBUS_5V": 5 },
  "conditions": "USB powered, nominal DC, 25 C"
}
```

按原生网表填写实际网名与已知电压，不直接照抄这三个名字。JSON 使用 UTF-8、无 BOM；PowerShell 5.1 写 JSON 时不要使用默认编码的 `>` 或 `Out-File`，可在编辑器选择 UTF-8，或使用 `[System.IO.File]::WriteAllText(..., ..., [System.Text.UTF8Encoding]::new($false))`。

`diagnose` 省略 `rules` 时会按已有 profile 选择适用规则；传统 `audit` / `review-project` 的缺省规则口径不同，不应据此认为自动全开。使用传统入口时显式配置 `rules`，可通过 `node scripts/agent-bridge.mjs list-rules` 获取合法名称。

再运行：

```powershell
$boardguardRun = 'out/controller-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
node scripts/diagnose.mjs 'C:\Boards\controller\controller.eprj3' --config 'C:\Boards\controller.config.json' --out $boardguardRun
```

检查 `diagnosis.json` 的 `report.coverage`：有多少器件真正获得参数核验、多少没有资料、哪些约束无法完成。不要为得到通过而随意缩小 `reviewScope`；若明确只审一个接口，报告结论也只适用于声明范围。

### 6.4 让工具核对接线意图

两个引脚接同一网络本身不一定有错，工具还需要知道接口规范要求。针对 UART、连接器或模块接口，可在配置加入有真实来源的连接要求：

```json
{
  "rails": { "GND": 0, "VDD_3V3": 3.3 },
  "connectionContracts": [
    {
      "id": "host-uart-rx",
      "from": { "component": "J1", "pin": "2" },
      "to": { "component": "U1", "pin": "31" },
      "relation": "same-net",
      "source": "替换为真实接口规范名称、版本、页码及该两脚的连接要求"
    }
  ]
}
```

上面只展示格式：位号、引脚号和来源必须替换为本板核实内容，不能把示例当通用 UART 映射。程序检查真实网络是否满足要求；这不等于测量外接线缆或实物焊点导通。

## 7. 可选：让 BoardGuard 自己调用模型

已有 MCP 宿主可以用自己的模型调只读工具，无须再为 BoardGuard 设置密钥。下面是**独立运行 `diagnose --provider`** 的方式。

为一个兼容 Chat Completions 工具调用格式的端点配置当前进程环境。将端点和模型换成你实际有权限使用的值；不要把密钥写进文档、配置文件或 Git。

```powershell
$env:CUSTOM_BASE_URL = 'https://YOUR_ENDPOINT/v1'
$env:CUSTOM_MODEL = 'YOUR_TOOL_CAPABLE_MODEL'
$boardguardSecret = Read-Host '输入 API key（隐藏输入）' -AsSecureString
$boardguardCredential = [System.Net.NetworkCredential]::new('', $boardguardSecret)
$env:CUSTOM_API_KEY = $boardguardCredential.Password
Remove-Variable boardguardCredential,boardguardSecret

# 可选：验证模型解释请求能否往返，不证明工具调查能力
node scripts/model-review.mjs --probe --provider custom

# 有意选择 provider 后才会向该端点发送设计连接数据
$boardguardRun = 'out/model-investigation-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
node scripts/diagnose.mjs docs/demo/before.netlist.json --config configs/demo.config.json --provider custom --max-rounds 12 --out $boardguardRun

# 使用结束后移除当前 PowerShell 的密钥变量
Remove-Item Env:CUSTOM_API_KEY
```

`CUSTOM_BASE_URL` 填 API 基址，不要包含 `/chat/completions`；客户端会拼接路径。模型必须能按本项目请求格式返回工具调用；“HTTP 能访问”或“probe 成功”不证明调查流程完成。

读取 `diagnosis.json` 中 `investigation.status`：`LOCAL_ONLY` 为本地核验，`MODEL_NOT_CONFIGURED` 为配置缺失，`COMPLETED` 仅为有界调查完成；失败、无效回复和预算耗尽保留为未完成。已核实问题仍保留。v0.4.0 发布验证没有完成真实模型自主调查实测，需在自己的端点另行验收，不能引用旧模型解释测试替代。

所选端点会接收器件清单、网络名、配置和工具查询结果。原生工程文件、PDF 与凭据不作为设计内容上传；宿主自己如何处理工具结果仍取决于宿主设置。保密工程先用不带 `--provider` 的本地检查。

## 8. 读结果、生成方案与分享

### 8.1 结果文件与退出码

| 文件或字段 | 怎么看 |
|---|---|
| `diagnosis.md` | 先读：结论、原生 DRC、连接差异、约束问题、规则风险与待补证据 |
| `diagnosis.json` | 完整事实、页表来源、计算条件、工具调用与覆盖范围 |
| `config-draft.json` | 待核实配置和电压线索；不要自动接受 |
| `native/` | 本次 EDA 的原生导出与 DRC；网表输入模式没有这一层实测 |
| `project/` | 本次原生诊断的工程副本 |
| `source.originalUnchanged` | 原件摘要前后是否一致 |

普通 `diagnose` / `review-project` 审查退出码：

| 退出码 | 含义 | 后续动作 |
|---|---|---|
| 0 | 本次支持范围通过 | 继续核对覆盖范围；不等于整板认证 |
| 1 | 输入、环境或执行失败 | 排除失败并重跑，本次不能用于放行 |
| 2 | 发现电气风险或原生问题 | 查看具体对象和依据，安排修正 |
| 3 | 需要补充证据或检查未完整 | 补充电压、器件资料、接口意图或完成缺失检查 |

`confirmedConstraints` 和 `ruleRisks` 可能指向同一根因，不能相加当独立缺陷数。仅输入网表时没有原生 DRC，不能据此整板放行。

案例验证脚本的退出 0 表示**期望匹配**；修复、布局、批量脚本有各自的退出码契约，不能套用上表。例如 `agent-run` 退出 0 也可能只是生成了方案。

### 8.2 生成修复方案

用同一份明确配置生成方案：

```powershell
$boardguardPlan = 'out/repair-plan-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
node scripts/agent-run.mjs 'C:\Boards\controller\controller.eprj3' 'C:\Boards\controller.config.json' --out $boardguardPlan
```

阅读其中的 `repair-plan.md`、`repair-plan.json` 和 `agent-run.md`。默认不写回工程；无确定性提案时会停在需人工，不是任何问题都能自动修。

确实批准该方案后才执行：

```powershell
node scripts/agent-run.mjs 'C:\Boards\controller\controller.eprj3' 'C:\Boards\controller.config.json' --out $boardguardPlan --apply "$boardguardPlan/repair-plan.json"
```

执行前会核对方案、原件、配置、profile 与运行代码摘要；期间有变更就重新生成方案。改动只发生在副本，每一步保存、重开并复检，不过闸门则回滚。PCB 不自动同步，保留的电气修改也不能直接视为可投板结果。`agent-run` 退出 4 表示闸门拒绝或恢复相关问题，必须查看 `agent-run.json` 的停止原因和恢复记录。

首次部署只需完成前面的只读样例与原生链路验证；不要把执行 `--apply` 当成安装的必要步骤。

### 8.3 分享诊断包

```powershell
node scripts/collect-report.mjs $boardguardRun
```

用 `$boardguardRun` 指向实际完成的运行目录。默认包保留状态、计数和摘要；`--full-evidence` 才加入完整证据，`--include-project` 才加入工程。默认包适合反馈安装问题；需要定位具体网络时再自行检查并决定分享哪些证据。原始 `preflight --json` 含本机路径，不要未经检查直接公开。

## 9. 常见问题

| 现象 | 处理 |
|---|---|
| `Cannot find module ...scripts...` | 当前目录不对；进入有 `package.json` 的目录，或使用脚本绝对路径 |
| Node 版本过低 | 更新 Node 后重新打开终端，再检查 `node --version` |
| PowerShell 不允许执行 `npm.ps1` | 直接用 `node scripts/run-regressions.mjs`；无需放宽整机执行策略 |
| 找不到 `lceda-pro.exe` | 确认安装的是专业版，设置 `LCEDA_CLI` 与 `LCEDA_PRO_EXE`；桌面宿主另填 MCP 的 `env` |
| 只给 `.eprj3` 后打不开 | 把同级 `sch/`、`pcb/` 及其他原工程目录一起保留 |
| 预检通过但原生检查失败 | 预检不启动 EDA；查看本次 stderr 和 `native/`，先排查工程完整性与 CLI 会话 |
| EDA 卡住或不能激活图页 | 先停止重复启动任务，运行 `node scripts/eda-sessions.mjs --json` 查看；`--clean` 只用于清理识别到的 CLI 空工程僵尸槽，不是关闭所有窗口或所有同路径会话 |
| MCP 服务一启动就没有输出 | stdio 服务等待宿主输入是正常的；让宿主实际调用 info / check_case |
| 终端可用、宿主里找不到 Node/EDA | 使用 Node 和脚本绝对路径，在 MCP `env` 中提供 EDA 路径，重新连接 |
| 网络或位号在报告中找不到 | 先查原生网表与 `inspect_component`；使用工程符号的引脚号，不直接套封装脚号 |
| 输出目录被拒绝或提示已有任务 | 使用新目录；输出与输入互不包含；不要删除正在运行的锁文件 |
| 发布包有 1 个测试跳过 | 核实为厂商 PDF 副本校验；与缺陷验证失败不同 |
| 0 发现但仍退出 3 | 阅读待确认和覆盖范围；缺资料或缺原生检查时，这是预期行为 |
| 模型 probe 成功，调查失败 | 查看 `investigation.status`；核实端点是否真正支持所用工具调用格式、模型权限和预算 |

## 10. 交付给别人时的验收清单

记录每一层实际完成的结果，便于反馈和复现：

| 层级 | 验收依据 |
|---|---|
| 版本与文件 | `info.version` 为 0.4.0；ZIP SHA-256 或 Git 标签提交一致 |
| 离线案例 | 三场景复演、25 份证据复核、7 个固定案例、7 个定位案例符合预期 |
| 回归 | 公开 Git / ZIP 均为 254 通过 + 1 个明确 PDF 跳过；0 失败 |
| 本机 EDA | 当前版本号；对讲机本次诊断存在 `native/`，DRC 与连接检查完成，`originalUnchanged: true` |
| Agent 宿主 | 记录宿主及版本；真实 check_case 调用和调查查询返回，不只截图“已连接” |
| 外部模型（选用） | 记录端点提供方、模型名、`investigation.status`；不记录密钥 |
| 自己的板子 | 保存配置、覆盖范围、待确认清单与原生检查，按实际工况复核 |

完成哪一层就写哪一层。v0.4.0 的第二台电脑实测、新独立留出集与连续两步均成功修复尚未完成；离线回归或一次样例成功不能代替这些证据。

进一步阅读：[自主调查与边界](autonomous-diagnosis.md)、[发布验证记录](integration/2026-12-05-autonomous-diagnosis.md)、[宿主接入历史记录](integration/agent-hosts.md)、[有界修复机制](integration/agent-loop.md)。
