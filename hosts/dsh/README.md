# DSH（DeepSeek Harness）宿主接入

目标：让 **DSH 这个宿主**（不是模型）通过 MCP 拉起 BoardGuard，并留下"宿主真的调用了工具"的证据，而不只是"配置文件写对了"。

## 1. 文件

| 文件 | 作用 |
| --- | --- |
| `dsh-mcp-patch.yml` | DSH profile patch：插入 `@deepseek-ai/dsh-mcp-client`，`serverName=boardguard`，stdio 启动 `scripts/mcp-server.mjs` |
| `../../../scripts/host-check.mjs` | 宿主层检查：组合配置 → 真起 headless 会话调工具 → 读会话日志核对 |
| `../../../src/host-registry.mjs` | 宿主登记表 + patch 生成器 + `--dump-config` 解析（纯函数） |

patch 内容由 `renderDshMcpPatch()` 生成，仓库里的文件必须与生成结果一致，`node --test` 会守这一致性（防止手改后漂移）。

## 2. 三种接法

### 2.1 一次性（不碰任何 profile，推荐先这样验）

```powershell
node scripts/host-check.mjs --resolve-credentials
# 等价于：
dsh --profile boardguard --patch hosts/dsh/dsh-mcp-patch.yml "调用一次 mcp__boardguard__boardguard_check_case"
```

工具在会话里以 `mcp__boardguard__<toolName>` 出现，例如：

- `mcp__boardguard__boardguard_info`
- `mcp__boardguard__boardguard_list_cases`
- `mcp__boardguard__boardguard_list_rules`
- `mcp__boardguard__boardguard_check_case`
- `mcp__boardguard__boardguard_print_prompt`
- `mcp__boardguard__boardguard_review_project`

### 2.2 只看配置层（不需要模型凭据）

```powershell
dsh --profile headless --patch hosts/dsh/dsh-mcp-patch.yml --dump-config
```

`--dump-config` 走的是 DSH 自己的配置组合代码，输出里能看到：

```text
- id: mcp-boardguard
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: boardguard
    transport: stdio
    command: node
    args:
      - C:/BoardGuard/scripts/mcp-server.mjs
    cwd: C:/BoardGuard
```

### 2.3 常驻（GUI/桌面宿主）

把 `dsh-mcp-patch.yml` 里 `- insert:` 那一块并进 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml` 末尾，**重启 DSH** 生效。桌面 profile 由 Electron 应用独占管理（CLI 的 `--dump-config` 会拒绝），所以只能这样写，或者用 DSH 设置页里的 MCP 配置项。

回滚：删掉追加的那一块，或恢复备份文件。

配置后检查只有一个同名服务条目，桌面宿主重启后再执行真实工具验证。

> 注意：DSH 的 `- insert:` 不按 id 去重。同一个 profile 里已经并了 `mcp-boardguard` 时，再叠 `--patch hosts/dsh/dsh-mcp-patch.yml` 会变成**两条**同名条目（实测 dump-config 出现 2 条）。`scripts/host-check.mjs` 因此会先看 profile 里有没有，有就只用 profile，不再叠 patch。

## 3. 已验证的证据（2026-12-04）

- 宿主：DSH `0.2.1-rc.2`，profile `boardguard`（bundles: base + headless），CLI `...\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd`
- 命令：`dsh --profile boardguard --patch hosts/dsh/dsh-mcp-patch.yml "<prompt>"`，退出码 0
- 请求头里 `tools` 数组包含 6 个 `mcp__boardguard__*` 工具（共 34 个工具）
- 会话日志里的真实事件：`tool/call` → `mcp__boardguard__boardguard_check_case`，参数 `{"caseId":"case-01"}`；`tool/result` 返回 `status: "PASSED"`、`exitCode: 0`，内容与本机 `node scripts/agent-bridge.mjs check-case case-01` 一致（含同一 `sha256`）
- 原始证据：`%USERPROFILE%\.dsh\sessions\--D-board-guard--\session-*\session.v4.jsonl.zstd`（zstd 压缩的 jsonl，`scripts/host-check.mjs` 会解压并解析）
- 产物：`out/hosts/dsh.json`、`out/hosts/dsh.md`、`out/hosts/dsh-headless.log`

## 4. 常见问题

- **CLI 报 `MISSING_CREDENTIAL: llm-pi-ai` / `llm-deepseek`**：headless 进程拿不到 GUI 凭据服务里的密钥。要么在启动环境里 export 对应 `*_API_KEY`，要么用 `--resolve-credentials` 让脚本从 `%USERPROFILE%\.dsh\.credentials.yaml` 的 `refs` 取引用注入子进程环境（脚本不打印明文、不落盘）。
- **`--dump-config` 报 `profile "desktop" is managed exclusively by the Electron application`**：桌面 profile 只能由应用本身组合，属预期；用 `headless` + `--patch` 验证配置。
- **模型说调用了工具但没真调**：以会话日志里的 `tool/call` 为准，不要相信自然语言自述。`host-check` 就是这么判的。

## 5. 边界

- 只覆盖 DSH。其他宿主（QoderWork / Trae / Codex / Claude Code / Google Antigravity / WorkBuddy / 自研框架）在 `src/host-registry.mjs` 里登记为 `unverified`，没有实测就不写通过。
- 宿主层通过**不等于**模型厂商通过：模型厂商仍按 `docs/兼容性验证.md` 单独计数；DSH 本地 DeepSeek 端点只算兼容层。
- `boardguard_review_project` 会启动本机嘉立创 EDA，宿主层检查默认只调 `boardguard_check_case`。