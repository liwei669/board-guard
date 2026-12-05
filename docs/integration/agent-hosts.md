# Agent 宿主接入：一个 MCP / CLI，适配多家

日期：2026-12-04
目标：让 BoardGuard 不绑定某一家 Agent 宿主。截图里列的 DSH、QoderWork、Trae、Codex、Claude Code、Google Antigravity、WorkBuddy、自研及开源框架，优先通过 **MCP** 接入；不支持 MCP 的宿主，用 **CLI + JSON** 兜底。

先说明一个口径：截图里这些是 **Agent 宿主 / 框架**，不是模型厂商。宿主负责规划、调用工具、执行命令；模型厂商仍按 `docs/兼容性验证.md` 单独计数。**接上 WorkBuddy 不等于多一家厂商。**

## 1. 架构

```text
Agent 宿主（DSH / Codex / Claude Code / WorkBuddy / ...）
        │  MCP tools  或  CLI JSON
        ▼
BoardGuard 确定性内核
  ├─ 固定案例审查（check-case）
  ├─ 生成模型提示词（print-prompt）
  ├─ 真实工程接入（review-project）
  └─ 规则/案例清单（list-rules / list-cases）
```

模型只负责解释和选择工具；判定、电压计算、最终采纳仍由确定性代码完成。宿主不需要理解 BoardGuard 内部实现，只需要调用稳定工具名。

## 2. 方式一：MCP（推荐）

启动本地 MCP 服务：

```bash
node scripts/mcp-server.mjs
```

通用 MCP 配置（JSON 类宿主）：

```json
{
  "mcpServers": {
    "boardguard": {
      "command": "node",
      "args": ["C:\\BoardGuard\\scripts\\mcp-server.mjs"]
    }
  }
}
```

Codex 的 TOML 配置：

```toml
[mcp_servers.boardguard]
command = "node"
args = ["C:\\BoardGuard\\scripts\\mcp-server.mjs"]
```

Claude Code：

```bash
claude mcp add boardguard -- node "C:\BoardGuard\scripts\mcp-server.mjs"
```

WorkBuddy、Trae、QoderWork、Google Antigravity、DSH：在各自的 MCP Servers / 连接器设置中新增本地 stdio 服务，命令填 `node`，参数填 `C:\BoardGuard\scripts\mcp-server.mjs`。不同版本的菜单名称可能不同，但配置项都是 command + args。

MCP 工具：

| 工具 | 作用 | 是否调模型 |
|---|---|---|
| `boardguard_info` | 版本、案例数、规则数 | 否 |
| `boardguard_list_cases` | 列出 case-01…04 | 否 |
| `boardguard_list_rules` | 列出十二条确定性规则 | 否 |
| `boardguard_check_case` | 跑固定案例并与 expected 比对 | 否 |
| `boardguard_print_prompt` | 生成提示词和 request.json | 否 |
| `boardguard_review_project` | 真实 `.eprj3` 打开、导网表、DRC、审查 | 否 |

`boardguard_review_project` 需要本机安装嘉立创EDA专业版；没有 EDA 时，用 `check_case` 和 `print_prompt` 即可。

### 2.1 DSH（DeepSeek Harness）宿主层实测：已通过

配置与复跑说明见 [hosts/dsh/README.md](../../hosts/dsh/README.md)，一条命令复现：

```powershell
node scripts/host-check.mjs --resolve-credentials
```

它做三件事，任何一步不过就不写通过：

1. 用 `hosts/dsh/dsh-mcp-patch.yml` 让 **DSH 自己的配置组合器**认领这条 MCP 条目（`dsh --profile headless --patch ... --dump-config` 输出里出现 `id: mcp-boardguard` / `serverName: boardguard` / `command: node` / `args: .../scripts/mcp-server.mjs`）；
2. 真起一个 headless 会话（`dsh --profile boardguard --patch ... "<prompt>"`），由宿主进程拉起 MCP 服务、由模型选中工具；
3. 解压 DSH 的会话 jsonl（zstd），核对**宿主侧真的发生了工具调用**，而不是模型口头自述。

2026-12-04 的实测记录：

| 项 | 值 |
| --- | --- |
| 宿主 | DeepSeek Harness（DSH）`0.2.1-rc.2` |
| profile | `boardguard`（bundles: `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-headless`） |
| CLI | `...\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd` |
| 命令 | `dsh --profile boardguard --patch hosts/dsh/dsh-mcp-patch.yml "<prompt>"`，退出码 0 |
| 暴露的工具 | 6 个：`mcp__boardguard__boardguard_{info,list_cases,list_rules,check_case,print_prompt,review_project}`（请求头 `tools` 数组共 34 个） |
| 真实调用 | `tool/call` → `mcp__boardguard__boardguard_check_case`，参数 `{"caseId":"case-01"}` |
| 工具返回 | `status: "PASSED"`、`exitCode: 0`、`findings` 1 条，与本机 `agent-bridge check-case case-01` 完全一致（同一 `sha256`） |
| 原始证据 | `%USERPROFILE%\.dsh\sessions\--D-board-guard--\session-*\session.v4.jsonl.zstd`（`scripts/host-check.mjs` 解压后解析） |
| 产物 | `out/hosts/dsh.json`、`out/hosts/dsh.md`、`out/hosts/dsh-headless.log` |

两个坑，已经写进脚本和文档：Windows 上 `dsh` 是 `.cmd` 包装（`ELECTRON_RUN_AS_NODE=1` 起 Electron 跑 `app.asar` 里的 `cli.js`），所以要么用 `cmd.exe` 包装、要么直接拉 `DeepSeek Harness.exe --expose-internals <asar>/cli.js`；另外 CLI 拿不到 GUI 凭据服务里的密钥，需要 `--resolve-credentials` 从 `~/.dsh/.credentials.yaml` 的 `refs` 注入子进程环境（不打印明文）。

GUI（桌面 profile）要用的话，把 patch 里 `- insert:` 那一块并进 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`，**重启 DSH** 后工具以 `mcp__boardguard__*` 出现；桌面 profile 由 Electron 应用独占管理，CLI 的 `--dump-config` 会拒绝它，属预期。

## 3. 方式二：CLI + JSON（兜底）

任何能执行 shell 的宿主都能用：

```bash
node scripts/agent-bridge.mjs info
node scripts/agent-bridge.mjs list-cases
node scripts/agent-bridge.mjs list-rules
node scripts/agent-bridge.mjs check-case case-01
node scripts/agent-bridge.mjs print-prompt case-01
node scripts/agent-bridge.mjs review-project "D:\path\board.eprj3" "configs\board.config.json" out\agent-review
```

每次 stdout 只输出一个 JSON 文档，诊断写 stderr。宿主直接解析 JSON，不需要抓终端里的自然语言。

2026-12-04 已用 CLI 桥在演示工程上跑过一次真实审查：

```bash
node scripts/agent-bridge.mjs review-project docs\demo\before-project\boardguard-pullup-demo-20261203.eprj3 configs\demo.config.json out\agent-bridge-test
```

返回 `status=ISSUES_FOUND`、1 条 finding、DRC 5 条/2 页，输出 JSON/Markdown 到 `out/agent-bridge-test/`。这证明 `review_project` 经 CLI 桥可用；MCP 的 `tools/call` 走的是同一个 `callTool`。

## 4. 宿主接入验收

对每家宿主，至少记录这四步：

1. `initialize` 成功，返回 `serverInfo.name = boardguard`；
2. `tools/list` 能看到 `boardguard_check_case`；
3. 调 `boardguard_list_cases` 返回 7 个案例（case-01…04 拟合案例 + case-06…08 独立交付案例）；
4. 调 `boardguard_check_case` 返回 `status=PASSED`。

只完成“能启动 MCP”不算通过；要记录宿主名称、版本、调用的工具、返回结果和日期。

2026-12-04 先用官方 **MCP Inspector CLI**（不是本项目自写客户端）做了互操作测试：

```bash
npx -y @modelcontextprotocol/inspector@latest --cli node scripts/mcp-server.mjs --method tools/list
npx -y @modelcontextprotocol/inspector@latest --cli node scripts/mcp-server.mjs --method tools/call --tool-name boardguard_list_cases
npx -y @modelcontextprotocol/inspector@latest --cli node scripts/mcp-server.mjs --method tools/call --tool-name boardguard_check_case --tool-arg caseId=case-01
```

结果：`tools/list` 返回 6 个工具；`boardguard_list_cases` 返回 `count=4`；`boardguard_check_case` 返回 `status=PASSED`、`exitCode=0`。这说明标准 MCP 客户端可以完成握手、列举和调用，不只是本项目自写测试能跑。

当前状态（宿主登记表在 `src/host-registry.mjs`，`node --test` 会守着"没实测不许写通过"）：

| 宿主 | 接入方式 | 协议层 | 宿主层实测 |
|---|---|---|---|
| **DSH** | MCP stdio（`dsh-mcp-client`）/ CLI | 已由 Inspector 覆盖 | **已通过**（`0.2.1-rc.2`，`mcp__boardguard__boardguard_check_case` → `PASSED`，见 2.1） |
| QoderWork | MCP / CLI | 已由本地 MCP 测试覆盖 | 未实测（本机未安装） |
| Trae | MCP / CLI | 已由本地 MCP 测试覆盖 | 未实测（本机未安装） |
| Codex | MCP / CLI | 已由本地 MCP 测试覆盖 | 未实测（PATH 上无 `codex` CLI） |
| Claude Code | MCP / CLI | 已由本地 MCP 测试覆盖 | 未实测（本机未安装） |
| Google Antigravity | MCP / CLI | 已由本地 MCP 测试覆盖 | 未实测（本机未安装） |
| WorkBuddy | MCP / CLI | 已由本地 MCP 测试覆盖 | 未实测（本机未安装/未登录） |
| 自研 / 开源框架 | CLI JSON / MCP | 已通过 `agent-bridge` 测试 | 未实测（可直接接，但没逐框架登记） |

**“协议层覆盖”不等于“宿主层实测通过”。** 没有安装、没有账号、没有可用模型的宿主，只能留“待验证”，不能写通过。

## 5. 模型与厂商口径

- 宿主内置模型（例如 WorkBuddy 的混元、Codex 的宿主模型）：厂商按实际模型登记；宿主版本单独记录。
- 宿主接自定义 API（DeepSeek、Ark、中转站）：厂商按 API 提供方登记；同一个厂商只计一次。
- `--print-prompt` / `--replay` 属于 Agent 宿主执行，`transport=replay`，不能写成 API 实测。
- MCP/CLI 只证明“工具能被调用”，不证明模型兼容；模型兼容仍要单独跑 `case-01…04` 并留原始记录。

## 6. 测试

```bash
node --test tests/agent-tools.test.mjs
node --test tests/host-registry.test.mjs
```

覆盖：案例清单、确定性审查、提示词生成、MCP `initialize` / `tools/list` / `tools/call`；宿主登记表字段合法性、"没实测不许写通过"、DSH patch 与生成器一致（防手改漂移）、`--dump-config` 解析。

宿主层本身不是 `node --test` 能盖住的（要起真宿主进程），用 `node scripts/host-check.mjs --resolve-credentials` 单独跑，退出码 0 = 已验证 / 2 = 只到配置层 / 1 = 失败。

## 7. 边界

- MCP 服务是本地 stdio，不监听端口，不上传文件。
- `boardguard_review_project` 会启动本机嘉立创EDA；只在可信工程上使用。
- 各宿主版本更新可能改变 MCP 配置入口；以宿主当前文档为准。
- 没有 API key 的宿主只能做宿主层/提示词测试，不能做模型 API 实测。
