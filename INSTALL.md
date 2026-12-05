# 安装与试用（中英对照） / Install & Try (Bilingual)

> 版本 Version：**v0.4.0** ｜ 许可 License：Apache-2.0 ｜ 仓库 Repo：<https://github.com/liwei669/board-guard>
>
> 这个 zip 就是完整源码，解压即用，不需要 `npm install`（零运行时依赖）。
> This zip **is** the full source. Unzip and run — there is no `npm install` step (zero runtime dependencies).

**第一次部署请先看 [完整部署、接入与样例验证指南](docs/deployment.md)**：从下载校验开始，分别验证离线案例、真实 EDA、MCP 宿主和可选模型。 / First-time users: follow the [deployment and verification guide](docs/deployment.md).

v0.4.0 的调查入口为 `node scripts/diagnose.mjs <工程.eprj3>`，详见 [使用与证据边界](docs/autonomous-diagnosis.md)。`npm test` 明确选择正式回归目录；发布包不含许可未核实的厂商 PDF，归档副本校验会明确跳过一项，来源/版本/摘要索引保留。当前验证以 [本轮记录](docs/integration/2026-12-05-autonomous-diagnosis.md) 为准。

## 1. 这是什么 / What is this

**中文**：板前哨 BoardGuard 是一个投板前的电路审查与**有界自动修复** Agent。它读嘉立创EDA专业版的 `.eprj3` 工程，跑真实 DRC、导网表、按器件手册做确定性检查；只对**有确定性修复依据**的发现动手：复制工程 → 在副本上改一个引脚的网络 → 重开复检 → 六项闸门全过才保留，否则回滚；原工程逐文件 SHA-256 对账，不被修改。没有依据时它明确停手，交给人。

**English**: BoardGuard is a pre-fabrication circuit review and **bounded auto-repair** agent for JLCEDA (嘉立创EDA) Pro projects. It opens a real `.eprj3` project, runs real DRC, exports the netlist, and applies deterministic, datasheet-backed checks. It only acts on findings that have a deterministic repair proposal: copy the project → change exactly one pin's net on the copy → reopen and re-review → keep the change only if six gates pass, otherwise roll back. The original project is hashed file-by-file and never modified. When there is no solid basis, it stops and hands over to a human.

## 2. 环境要求 / Requirements

| 中文 | English |
|---|---|
| Windows 10/11（当前实测平台） | Windows 10/11 (the tested platform) |
| Node.js ≥ 22（推荐 24 LTS） | Node.js ≥ 22 (24 LTS recommended) |
| 嘉立创EDA专业版（实测 4.1.126，免费） | JLCEDA Pro (tested 4.1.126, free) |
| 模型 key 可选：本地核验/有界修复不需要；独立调用模型解释或调查时需要 | Model key is optional: local verification/repair needs none; direct model explanation or investigation requires one |

## 3. 解压后三条命令 / Three commands after unzipping

```powershell
node scripts/preflight.mjs --json
node scripts/diagnose.mjs "samples/real-projects/intercom/嘉立创工程.eprj3" --config configs/intercom.config.json
node scripts/run-regressions.mjs
```

| 命令 / Command | 预期 / Expected |
|---|---|
| `preflight --json` | `"ok": true`，并显示嘉立创EDA 版本 / prints `"ok": true` and the EDA version |
| `diagnose ...` | 退出码 **3**（待确认），本机 v0.4.0：0 已核实约束问题 / 0 规则风险 / 19 待确认；原生 DRC 与连接差异 0 / exit **3**, 0 confirmed constraints, 0 rule risks, 19 unverified; native DRC/connectivity clean |
| `run-regressions` | 公开 Git 与发布包均不含厂商 PDF：254 通过、1 跳过、0 失败 / public Git and archive omit vendor PDFs: 254 pass, 1 skip, 0 failures |

三条都只读或只写 `out/`，不会改 `samples/` 和任何原工程。 / All three are read-only or write only under `out/`; nothing in `samples/` or your project is modified.

## 4. 修复：先出方案，人确认后才改 / Repair: plan first, apply only after you approve

```powershell
# 默认只出方案，工程一个字节都不写 / plan only, nothing is written
node scripts/agent-run.mjs "<你的工程副本>.eprj3" "configs/<板>.json" --out out/agent-run/run-01

# 看过 repair-plan.md、同意后再执行 / after you review and approve
node scripts/agent-run.mjs "<你的工程副本>.eprj3" "configs/<板>.json" --out out/agent-run/run-01 --apply out/agent-run/run-01/repair-plan.json
```

方案 `repair-plan.md` 写明：哪条问题、改哪个器件的哪个脚、从哪根网改到哪根网、依据哪份手册哪一页、改完必须过哪六项复检；没有确定性提案的发现单列“需人工判断”并给修改意见。**没有你的确认，它不会写工程。** / The plan states the finding, the exact pin/net change, the datasheet evidence, and the six post-checks; findings without a deterministic proposal are listed separately with advice. **Nothing is written without your approval.** 执行时会核对工程与配置的 SHA-256，方案过期会被拒绝。

结果在 `out/agent-run/run-01/agent-run.json` 和 `agent-run.md`：退出码、尝试/保留步数、每步六项闸门、发现数前后、原工程是否未被修改。 / Results land in `agent-run.json` / `agent-run.md`: exit code, steps taken/kept, per-step gates, findings before/after, and whether the original stayed untouched.

没有可自动修的发现时这是正常结果：退出码 **2**（`PARTIAL`，修了一部分）或 **3**（`REVIEW_REQUIRED`，交给人），不是失败。 / If nothing is auto-fixable, that is a normal outcome: exit code **2** (`PARTIAL`, some findings fixed) or **3** (`REVIEW_REQUIRED`, needs a human) — not a failure.

## 5. 接进你的 AI 宿主 / Connect to your AI host

```powershell
node scripts/mcp-server.mjs    # stdio MCP server
```

宿主配置（把路径换成解压位置）/ Host config (replace the path with your unzip location):

```json
{
  "mcpServers": {
    "boardguard": {
      "command": "node",
      "args": ["C:\\Users\\YOUR_NAME\\BoardGuard\\boardguard-v0.4.0\\scripts\\mcp-server.mjs"]
    }
  }
}
```

Claude Code / Cursor / Codex / DSH 等的配置差异见 `docs/integration/agent-hosts.md`。 / See `docs/integration/agent-hosts.md` for host-specific config differences.

**任何 OpenAI 兼容的模型厂商**都能接，自带 key 即可，不需要改代码： / **Any OpenAI-compatible model provider works** with your own key, no code changes:

```powershell
$env:CUSTOM_API_KEY='<key>'; $env:CUSTOM_BASE_URL='https://<host>/v1'; $env:CUSTOM_MODEL='<model>'
node scripts/model-review.mjs --probe --provider custom
```

常见厂商端点速查见 `docs/model/providers.md` 2.6。 / Common provider endpoints: `docs/model/providers.md` §2.6.

## 6. 已验证的证据 / Verified evidence

- demo 故障板：真实写回，发现 **1→0**，DRC **5/53→3/51**，修复后网表与官方修复版一致 / demo fault board: real write-back, findings **1→0**, DRC **5/53→3/51**, repaired netlist matches the official fix.
- 公开证据与当前限制统一见 [验证汇总](docs/validation.md)。 / See the [public validation summary](docs/validation.md) for evidence and outstanding checks.
- 对讲机真实工程：0 发现 / 10 待确认时退出 **3**，一条未动 / intercom project: with 0 findings / 10 unverified it exits **3** and changes nothing.

## 7. 边界（不夸大）/ Boundaries (no overclaiming)

只有被器件 profile 建模的器件才给电气结论；PCB 不自动同步；真实多步连续修复仍在补证据；不对整板正确性或安全性背书。 / Electrical verdicts only for profiled components; the PCB is not auto-synced; real-world multi-step repair evidence is still being collected; no whole-board correctness or safety guarantee.

## 8. 常见问题 / FAQ

- **找不到 lceda-pro**：装嘉立创EDA专业版，或设置 `LCEDA_CLI` 指向 `lceda-pro.exe`。 / Can't find lceda-pro: install JLCEDA Pro or point `LCEDA_CLI` at `lceda-pro.exe`.
- **节点版本低**：装 Node 24 LTS，`node -v` ≥ 22。 / Old Node: install Node 24 LTS, `node -v` must be ≥ 22.
- **EDA 崩溃/卡住**：`node scripts/eda-sessions.mjs --clean` 清僵尸会话，不要直接杀进程。 / EDA crash/hang: `node scripts/eda-sessions.mjs --clean`; don't kill windows you are editing.
- **网络差**：这个 zip 就是完整离线包；精简包不含 `docs/datasheets/` 的手册 PDF。 / Slow network: this zip is the complete offline package; the lite zip omits manual PDFs under `docs/datasheets/`.

## 9. 目录速览 / Repository map

| 路径 / Path | 内容 / Content |
|---|---|
| `src/` | 确定性内核：审查规则、网表、闸门、EDA 写回 / deterministic kernel: rules, netlist, gates, EDA write-back |
| `scripts/` | 命令行入口：审查、修复、批量、预检、报告打包 / CLI entry points |
| `configs/` | 每块板的规则配置 / per-board rule configs |
| `samples/` | 可运行样例工程 / runnable sample projects |
| `tests/` | v0.4.0 共 255 项回归；无 PDF 发布包明确跳过 1 项副本校验 / 255 tests; PDF-free archive skips one manual-copy check |
| `docs/` | 公开验证、脱敏证据、接入文档 / public validation, redacted evidence, integration docs |

许可证全文见 `LICENSE`（Apache-2.0）。 / Full license text: `LICENSE` (Apache-2.0).
