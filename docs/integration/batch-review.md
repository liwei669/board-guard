# 批量审查与 CI 门禁（`agent-batch`）

- 首次可用：2026-12-05
- 代码：`src/batch.mjs`（纯汇总逻辑）、`scripts/agent-batch.mjs`（编排）、`tests/agent-batch.test.mjs`（7 项离线测试）
- 定位：把「逐块打开 → DRC → 导网表 → 审查」变成一条可接流水线的命令，解决「应用面 = 一次只能看一块板」的问题
- 边界：**只审查、不写回**；自动修复仍走 [`agent-run`](agent-loop.md)，且必须逐块、有闸门

## 1. 一条命令

```powershell
node scripts/agent-batch.mjs <manifest.json> --out out/batch
# 或
npm run batch -- <manifest.json> --out out/batch
```

清单（`configs/batch.manifest.json` 是随仓库提交的示例）：

```json
{
  "projects": [
    { "label": "demo-pullup", "project": "docs/demo/before-project/boardguard-pullup-demo-20261203.eprj3", "config": "configs/demo.config.json" },
    { "label": "intercom", "project": "samples/real-projects/intercom/嘉立创工程.eprj3", "config": "configs/intercom.config.json" }
  ]
}
```

- 相对路径按仓库根目录解析（清单放在 `configs/` 下也按仓库根算，不会拼成 `configs/docs/...`）
- 清单里任一工程或配置不存在，命令直接退出 4 并列出问题，不会跳过
- `--dry-run`：只校验清单、打印将要审查的工程，**不启动 EDA**，退出 0，方便无 EDA 的机器先验配置

## 2. 退出码契约

| 退出码 | 含义 | CI 里怎么处理 |
| --- | --- | --- |
| 0 | 全部工程无电气发现、无待确认 | 放行 |
| 2 | 至少一块有电气发现 | 归档 `batch.md`/`batch.json`，按报告处理 |
| 3 | 有工程需要人工（无发现但有待确认，或 PCB 未参与核对） | 交人工，不当作通过 |
| 4 | 有工程执行失败（工程打不开、配置错误等） | 失败；`batch.json` 里对应行有 `error` |

取「最坏一块」：执行失败 > 有发现 > 需人工 > 全过。单块失败不会掩盖其他块的结果，汇总里逐块保留。

## 3. 真实运行（2026-12-05 本机）

4 块真实工程一次跑（本地清单含 `out/` 下的水板副本，`out/` 不入库，命令可重跑）：

| 工程 | 器件数 | 审查状态 | 电气发现 | 待确认 | 单块退出码 |
| --- | --- | --- | --- | --- | --- |
| `demo` 故障板 | 小 | `ISSUES_FOUND` | 1 | 0 | 2 |
| 对讲机真实工程 | 46 | `REVIEW_REQUIRED` | 0 | 10 | 3 |
| 水监测板 rev-a（正常版） | 86 | `SUPPORTED_RULE_PASSED` | 0 | 0 | 0 |
| 水监测板 rev-b（缺陷版） | 86 | `ISSUES_FOUND` | 4 | 0 | 2 |

汇总退出码 **2**；每块结果与逐块 `node scripts/review-project.mjs` 一致。产物：`out/agent-batch/local-01/batch.json`、`batch.md`。

随仓库提交的两块工程（`configs/batch.manifest.json`）一次跑：demo 1 条发现、对讲机 0 发现 / 10 待确认，汇总退出 2（产物 `out/agent-batch/committed-01/`）。

## 4. CI 里怎么用（诚实版）

本仓库的审查依赖**本机嘉立创EDA专业版 + CLI**（打开工程、真实 DRC、导网表），GitHub 托管 runner 上没有这个环境。所以：

- 托管 runner 上只能跑 `--dry-run`（校验清单与路径）和离线测试 `node --test`，**不能**宣称完成了整板审查；
- 真正要进流水线的是**自建 runner / 打样机**（装了嘉立创EDA专业版的 Windows 机器），步骤：

```yaml
- run: npm run batch -- configs/batch.manifest.json --out out/batch
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: boardguard-batch
    path: out/batch
```

退出码直接决定 job 成败；`batch.json` 里逐块有 `status/findings/unverified/proposals/pcbFindings/verdict/exitCode`。

## 5. 测试

`tests/agent-batch.test.mjs` 7 项：审查结果计数提取、字段缺失时的保守默认值、单块结论分类（失败/发现/需人工/通过）、汇总计数、最坏一块退出码、执行失败不抹掉其他块结果、退出码文案。全量 `node --test` 见 README 当前计数。

复现：

```powershell
node scripts/agent-batch.mjs configs/batch.manifest.json --out out/batch --dry-run
node scripts/agent-batch.mjs configs/batch.manifest.json --out out/batch
node --test tests/agent-batch.test.mjs
```