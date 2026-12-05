# 有界修复（`agent-run`）：先出方案，人确认后执行

- 首次可用：2026-12-05
- 代码：`src/agent-loop.mjs`（纯判定逻辑）、`src/repair-plan.mjs`（方案生成与过期校验）、`src/eda-write.mjs`（EDA 写回原语）、`scripts/agent-run.mjs`（编排）、`tests/agent-loop.test.mjs`（19 项）、`tests/gate-integrity.test.mjs`（3 项：缺 DRC 数据 / 新增 DRC 违规 / 新增待确认均拒绝）、`tests/repair-plan.test.mjs`（6 项）
- 本文所有数字都来自本机真实运行，产物路径写在对应小节；`out/` 不入库，命令可重跑

## 1. 它是什么 / 不是什么

**是**：一个**有界**的闭环——审查报告里只有「确定性内核已经给出修复提案」的发现才允许动手；每一步都在**副本**上改，改完重新审查，六项闸门全过才保留；任何一项不过就回滚到该步快照；全程对原工程逐文件 SHA-256 前后对账。

**不是**：不是让模型自由改板。没有提案的发现一律不猜、不动；不改器件、不改拓扑、不碰 PCB；不做「生成式画板」。

## 2. 两种模式：默认只出方案，`--apply` 才执行

**权限在人**：默认运行只审查、出 `repair-plan.json` / `repair-plan.md`，工程不被写；人看过方案后加 `--apply` 才进入写回流程。方案里带原工程清单 SHA-256 与配置 SHA-256，工程或配置一变，方案立即失效、拒绝执行（不会拿旧方案改新板）。

```powershell
# 1) 只出方案（默认）
node scripts/agent-run.mjs <工程.eprj3> <config.json> --out <输出目录>
# 2) 人工确认后执行
node scripts/agent-run.mjs <工程.eprj3> <config.json> --out <输出目录> --apply <输出目录>/repair-plan.json
```

- 方案内容：问题、器件.引脚、从哪根网改到哪根网、手册依据（文档/页码/表）、六项复检要求；无确定性提案的发现单列“需人工判断”并给修改意见。
- `--dry-run` / `--plan-only`：显式只出方案（等同默认），不动工程，退出 0。
- 退出码：**0** 已解决 / **2** 部分修复后仍有发现 / **3** 没有可自动修的项（待人工）/ **4** 写回或闸门失败已回滚 / **1** 执行异常。

## 3. 闭环判定链

1. 复制工程目录到 `out/.../project`，对原目录做逐文件 SHA-256 清单（`hashManifest`）。
2. 对副本跑一次完整 `review-project`：原理图 DRC → 导网表 → PCB DRC → PCB 网表一致性 → 12 条确定性规则。
3. `selectCandidates` 只挑同时满足「找到对应 finding」且「audit 给了 proposal」的项；匹配用 `component + pin`（地址脚）、`resistor + resistorPin`（上拉电阻）或「总线 SDA/SCL + 冲突地址」（多器件发现），全部按确定性字段，不做模糊匹配。
4. 快照整份工程到 `snapshots/step-N`（这是回滚点）。
5. `changePinNet` 在副本上写回一个引脚（见第 4 节）。
6. 重新跑完整审查，取新网表。
7. `evaluateGate` 六项闸门（见第 5 节）；不过就 `restore` 回快照，停止，退出 4。
8. 过了才把该步记为 accepted、把 `{component,pin}` 加进 `allowedPins`，继续下一步；直到没有候选或达到 `--max-steps`。

## 4. 两种写回原语（都只动一个引脚）

| 模式 | 触发条件 | 动作 | 真实案例 |
| --- | --- | --- | --- |
| `rename` | 该引脚的导线**自带显式网络名**（如 `P3V3`） | 删除该导线，按同一线段重建并命名成目标网络 | 水监测板真实写回；2026-12-05 的 `U5.4` 地址脚 `GND → P3V3` 也是这一模式（导线自带 `GND` 网络名） |
| `reattach` | 导线**没有显式网络名**，网络由电源符号决定 | 松开旧电源符号：删除原导线，保留从引脚出发、**不碰任何其他引脚**的一小段，并把它命名成目标网络 | demo 板 `R1.1`：原网络由 5V 电源符号决定，改为 `3V3` |

`reattach` 是这次补的：demo 板的 `R1.1` 导线 `getState_Net()` 是空字符串，5V 由坐标 `(280,700)` 的 `Power-5V` 电源符号带入，所以「改导线网络名」不适用；必须同时断开旧符号的物理连接，否则会把 5V 和 3V3 短在一起。实现里做了两道防呆：

- 旧导线必须**恰好**只碰到目标引脚和 `fromNet` 的电源符号引脚；碰到别的引脚就拒绝写回；
- 保留的那一小段端点不能落在任何器件引脚上；找不到空闲端点就沿最近一段方向拉 25 mil 短桩，并逐步缩短直到不碰引脚。

写回后 `sch_Document.waitForAllDocsConsistent` + `save`，并要求 `saved === true`、`waitForPersistReady` 返回 `ok`。

## 5. 六项闸门（demo 实测值）

| 闸门 | 判定 | demo 第 1 步实测 |
| --- | --- | --- |
| 目标发现消失 | 原 finding 键不再出现 | `PULLUP_RAIL_TOO_HIGH\|U1\|18` → 空 |
| 没有新发现 | 新 finding 键集合为空 | 空 |
| 网表只动该引脚 | `pinNetDelta` 恰好等于预期的一条 | `R1.1`：`5V` → `3V3` |
| 原理图 DRC 不增 | violations / items 均不增 | `5 / 53` → `3 / 51` |
| PCB DRC 不增 | violations 不增且未新出现 incomplete | `0 / false` → `0 / false` |
| PCB 差异只在预期引脚 | 新出现的 PCB 网表差异都落在 `allowedPins` | 无新差异 |

`pcbDiffOnlyExpectedPins` 的存在是为了如实区分两件事：**原理图已改、PCB 还没同步** 是预期结果（报告里记为「PCB 待同步」），不是新缺陷；但如果差异出现在别的引脚上，就说明写回改错了地方，闸门直接拒绝。

## 6. 真实运行证据（2026-12-05）

| 工程 | 命令要点 | 结果 |
| --- | --- | --- |
| demo 故障板 `docs/demo/before-project/…eprj3` | `--max-steps 3` | `SOLVED`，退出 0；1 步保留；`findings 1 → 0`；DRC `5/53 → 3/51`；原工程哈希一致 |
| 同一工程 `--dry-run` | 只列候选 | `DRY_RUN`，退出 0；1 条候选（`R1.1 5V→3V3`）；工程未动 |
| 对讲机真实工程 `samples/real-projects/intercom/嘉立创工程.eprj3` | `--max-steps 1` | `REVIEW_REQUIRED`，退出 3；`findings 0 / unverified 10`；`0` 候选；不猜 |
| 水监测板缺陷版（本机副本 `out/probe/p2/rev-b-defect/…eprj3`，86 器件） | `--max-steps 2` | `NO_AUTO_FIX`，退出 2（`PARTIAL`）；第 1 步保留：`U5.4`（TMP102 ADD0）`GND → P3V3`，地址 `0x48 → 0x49`，冲突消除；`findings 4 → 3`；剩余 3 条无提案，一条没猜；PCB 差异 112 条里只有 `U5.4` 落在本次修复引脚上 |

demo 那次写回的完整证据（JSON 在 `out/agent-run/demo-06/agent-run.json`）：

- 写回模式 `reattach`；删除导线 `43f2141975695556`（原网络无显式名，碰 `Power-5V` 的 `(280,700)` 引脚）；新导线 `b1a43e43d605f81d`，网络 `3V3`
- 实际改动文件两个：`boardguard-pullup-demo-20261203.eprj3`（`9a5511e3…` → `cc3a854c…`）、`sch/Schematic1/p1.esch2`（`bbb2e345…` → `ea1cc1f9…`）
- 修完的副本单独再跑一次 `review-project --dump-netlists`，网表与仓库里的官方修复版 `docs/demo/after-project/…` **逐网表一致**：`3V3: R1.1, U1.3` / `GND: U1.1` / `I2C_SDA: R1.2, U1.18`
- 报告里会明确写出：电气发现与待确认都已为 0，但整份工程仍是 `REVIEW_REQUIRED`——因为该 demo 的 **PCB 网表为空**（`PCB1: Expected a nonempty JLCEDA 2.0.0 netlist`），PCB 侧没有参与核对。这不是「整板通过」。

水监测板第 2 提案族的证据（JSON 在 `out/agent-run/water-i2c-02/agent-run.json`）：

- 写回模式 `rename`；删除导线 `1c7b9afb16b35ec2`（原网络 `GND`）；新导线 `726c052b95f6554b`，网络 `P3V3`；页 P3、引脚 U5.4
- 改动文件两个：`sch/Schematic1/p3.esch2`（`40860c82…` → `98b117c4…`）、`water-monitor-rev-b.eprj3`（`57a6bf60…` → `8c941c76…`）
- 六项闸门全过：目标键 `I2C_ADDRESS_CONFLICT|U5+U6|I2C_SDA/I2C_SCL@0x48` 消失；网表差异恰为 `U5.4 GND → P3V3`；原理图 DRC `1/5 → 1/5`；PCB DRC `70 → 70`；PCB 新差异为空（`U5.4` 在修复前就已经是 PCB 网表差异，本次没有新增引脚）
- 停止 `NO_AUTO_FIX`、退出 2（`PARTIAL`）：还剩 3 条发现，但确定性内核不给提案，闭环停手；原工程逐文件哈希一致
- 这次运行也修了报告归因：`final.pcbPendingSync` 只统计落在 `allowedPins` 上的 PCB 差异（本次 1 条），其余 `pcbPreExisting`（111 条）明确写成「修复前就存在」，不再把 112 条全算成「本次修复造成」

## 7. 边界（不要读成比实际更大的能力）

- 只修 **`src/audit.mjs` 产出 proposal** 的发现；12 条规则里目前只有两个提案族会产出可执行提案：`PULLUP_RAIL_TOO_HIGH` → `reconnect-pullup`（换电源网络），`I2C_ADDRESS_CONFLICT` → `relocate-address-pin`（地址脚换电平，仅限两个已解析目标、地址脚接在已声明电源轨、备用地址未被同总线占用）。其余规则只诊断、不自动改。
- 「只动一个引脚」是硬约束：不改器件值、不加/删器件、不改拓扑、不碰 PCB 布局。
- 写回依赖本机嘉立创EDA专业版（CLI `lceda-pro`），无 EDA 的机器只能跑 `--dry-run` 与离线测试。
- PCB 不会自动同步；原理图改动后 PCB 引脚差异是预期的，报告单列「PCB 待同步」，要同步需在 EDA 里执行 importChanges 并重铺铜，本脚本不做。
- demo 的 PCB 是空网表，所以 demo 的整板状态始终是 `REVIEW_REQUIRED`；闭环只对「电气发现」负责。
- 未在「多步连续修复」上做真实板验证：目前 demo 与本轮水监测板都只有 1 个可自动修候选，没有一块真实板出现 ≥2 个候选；多步逻辑由离线测试覆盖，不宣称真实多步已跑通。

## 8. 测试与门禁

`tests/agent-loop.test.mjs` **19 项**覆盖：候选匹配（含电阻路径）、I²C 地址冲突提案按总线 + 地址匹配与三种错配拒绝、过期提案拒绝、`pinNetDelta`、六项闸门通过 + 5 种失败变体 + `allowedPins` + 地址脚改接通过、`stepReportRow`、`findingKey`（含多器件 `key` 优先级）、`findingLocation`。全量 `node --test` **195 项全过**。

复现（需要本机 EDA）：

```powershell
node scripts/agent-run.mjs "docs/demo/before-project/boardguard-pullup-demo-20261203.eprj3" configs/demo.config.json --out out/agent-run/demo --max-steps 3
node scripts/agent-run.mjs "docs/demo/before-project/boardguard-pullup-demo-20261203.eprj3" configs/demo.config.json --out out/agent-run/demo-dry --dry-run
# 第 2 提案族：86 器件水监测板缺陷副本（本地复跑产物，out/ 不入库）
node scripts/agent-run.mjs "out/probe/p2/rev-b-defect/water-monitor-rev-b.eprj3" configs/water-monitor.config.json --out out/agent-run/water-i2c --max-steps 2
```

不需要 EDA 的复现：

```powershell
node --test tests/agent-loop.test.mjs
```