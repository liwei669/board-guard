# 真实 ERC（原理图 DRC）前后对比

本目录保存嘉立创EDA专业版**真实设计规则检查**的原始结果，用于回答一个具体问题：修复上拉电阻之后，是否**给原理图引入了新的电气规则问题**。

这不是网表推断，也不是源文件格式校验，而是由 EDA 内核执行的 `sch_Drc.check`。

## 结论

| 口径 | 修改前（`before-project`） | 修改后（`after-project`） |
|---|---|---|
| 参与检查的图页 | 2（`Schematic1`、`Schematic1_1`） | 2 |
| 违规条目（按规则分组） | 5 | 3 |
| 图元级条目（引脚/标识逐个计） | 53 | 51 |
| `error` 级 | 0 | 0 |
| **新增（ADDED）** | — | **0 条，0 个图元** |
| 消失（REMOVED） | — | 2 条，2 个图元 |

消失的两条都是 `SHOWDANDLING`（悬空网络标识警告），来自 R1 电源端由 5V 改接 3V3 后不再存在的两个网络标识。两次运行完全一致，可重复。

判定命令的退出码即结论：`0 = 未新增违规`。

## 复跑

需要本机已安装嘉立创EDA专业版（本轮 4.1.123，CLI 为 `C:/Program Files/lceda-pro/lceda-pro.exe`，可用环境变量 `LCEDA_CLI` 覆盖）。

```bash
node scripts/erc-check.mjs docs/demo/before-project/boardguard-pullup-demo-20261203.eprj3 out/erc-before.json
node scripts/erc-check.mjs docs/demo/after-project/boardguard-pullup-demo-20261203.eprj3  out/erc-after.json
node scripts/erc-diff.mjs   out/erc-before.json out/erc-after.json
```

第三条命令输出条目与图元两种口径的前后对比；本目录的 `erc-before.json`、`erc-after.json`、`erc-diff.json` 就是这套命令的产物（已去掉每次随机生成的会话 ID）。

无 EDA 环境时可只读本目录的 JSON 复核：`erc-diff.json` 里的 `added` 为 0，`removedDetail` 列出两条 `SHOWDANDLING`。

## 检查参数

`eda.sch_Drc.check(strict, userInterface, includeVerboseError)` 取 `(true, false, true)`：

- `strict = true`：warning 也计入不通过，偏向严格
- `userInterface = false`：不弹窗，纯程序调用
- `includeVerboseError = true`：返回逐条 `ISCH_DrcError`（含 `rule`、`type`、`net`、`primitives[]`）

## 两个实测时序坑（脚本已处理）

1. **`open --path` 返回不代表工程已就绪。** 立即取工程信息会拿到空结构，需要 `dmt_Project.waitForReady()` 并轮询到工程树非空。这也是历史上"`--path` 无头打开未进入工程"的真实原因——是时序，不是能力缺失。
2. **懒加载的文档标签在激活前不会加载。** 只 `openDocument` 然后等待，会一直停在 `notLoaded`，DRC 报 `doctype(0) not support check sch drc`。必须 `activateDocument(tabId)` 后再 `waitForDocumentReady`。
3. **同一工程不能有第二个 CLI 会话存活。** 旧会话占着工程时，新会话的 `activateDocument` 直接返回 `false`。脚本在打开前会关闭**同路径、同源为 cli** 的残留会话，不会触碰用户手动打开的窗口。

## 边界

- 只覆盖这两个受控片段（两个实体器件、含未连接引脚与空白 PCB），不能外推为全板 ERC 能力。
- 只证明"修复未引入新违规"，不证明原设计没有其它类型问题：`CHECKFLOATPIN` 的大量条目来自样例本身故意保留的未连接引脚，属已知状态，并非本次修复造成。
- DRC 结果是编辑器规则判定，不等于电气仿真或实板波形。
