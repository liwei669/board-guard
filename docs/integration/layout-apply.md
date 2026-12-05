# 布局写回与复检（P0 闭环）

> 目标：把「布局优化建议」从一张建议表变成可复现的闭环 —— 在**副本**上真的挪器件、把连在器件上的铜一起带走、同一会话逐条跑 DRC 闸门、关会话后**新开会话重开副本**复检，最后给出 `NO_WORSE` / `WORSE` / `NOT_COMPLETED` 三态判定。
>
> 数据来源：`samples/real-projects/intercom/嘉立创工程.eprj3`（对讲机双机共用载板，46 器件 / 34 网络 / 216 段走线 / 4 过孔）。所有写回只发生在 `out/layout-apply/<时间戳>/project` 副本上，原样本目录未被修改。

## 1. 结论先说

| 策略 | 计划移动 | 实际保留 | 最终 DRC | 连通性差异 | 信号网络 MST | 判定 |
| --- | ---: | ---: | --- | ---: | --- | --- |
| `raw`（只挪器件，不碰铜） | 8 | 8 | 0 → **120** | 0 | 30,062 → 28,291 mil | **WORSE** |
| `carry` + strict 闸门（铜跟随，逐条 DRC 回滚） | 8 | 3 | 0 → **0** | 0 | 30,062 → **29,743** mil | **NO_WORSE** |

一句话：**在这块已经布完线的真实板上，只挪器件必然拉断走线（120 条违规）；把焊盘上的走线端点一起带走、并且每挪一个就用 DRC 当闸门，就能留下 3 条真实可用的微调，总信号线长减少 319 mil，DRC 与网表都不变差。**

## 2. 复现命令

```powershell
# 只看计划，不打开 EDA、不写回
node scripts/apply-layout.mjs samples/real-projects/intercom/嘉立创工程.eprj3 --dry-run --out out/layout-apply/dry

# 真实写回（默认 carry + strict：铜跟随 + 逐条 DRC 闸门）
node scripts/apply-layout.mjs samples/real-projects/intercom/嘉立创工程.eprj3 --out out/layout-apply/run --max-moves 8

# 只挪器件、不做铜跟随：用来说明"只挪器件不够"
node scripts/apply-layout.mjs samples/real-projects/intercom/嘉立创工程.eprj3 --out out/layout-apply/raw --max-moves 8 --policy raw --gate none
```

退出码：`0` = NO_WORSE，`2` = WORSE，`1` = NOT_COMPLETED。产物：`layout-apply.json`（完整证据）+ `layout-apply.md`（人读报告）。

## 3. carry + strict 的实际结果（`out/layout-apply/run4`）

- 判定：**NO_WORSE**，无 incomplete 原因。
- DRC：同一会话基线 **0** 条 → 新会话重开副本后 **0** 条（`copperThickness1oz|Safe Spacing`、`otherClearance|Other Spacing`、`Common|No Connection` 全部为 0）。
- 网表：写回前/重开后 `pcb_Net.getNetlist('JLCEDA')` 逐引脚比对，**0 条差异**（`diffNetlists` → `PASSED`）。
- 位置：重开会话逐器件读回坐标，与写回时回读值**全部一致**（`mismatch: []`）；`pcb_Document.save()` 返回 true，副本 `.epcb2` SHA-256 由写回前变为 `b4fc8c1a9630…`（`changedOnDisk: true`）。
- 线长：信号网络 MST 30,062 → 29,743 mil（−319 mil，≈ −1.06%）；最长信号网络 `SQ_IN` 2,451 mil 不变。

保留下来的 3 条移动（每条该步 DRC 均为 0，且都带走了焊盘上的铜）：

| 器件 | dx | dy | 带走走线段 | 移动前坐标 | 移动后坐标 |
| --- | ---: | ---: | ---: | --- | --- |
| `ic_C6` | −150 | −30 | 4 | (3150, 1150) | (3000, 1120) |
| `ic_C3` | +75 | +90 | 2 | (1450, 1300) | (1525, 1390) |
| `ic_R11` | +40 | −77 | 3 | (1950, 1450) | (1990, 1373) |

被 DRC 闸门回滚的 5 条（每条回滚后 DRC 都回到 0，说明回滚本身是干净的）：

| 器件 | 该步 DRC 违规数 | 回滚后 DRC | 说明 |
| --- | ---: | ---: | --- |
| `ic_U1` | 66 | 0 | 大件，位移 200 mil 会连带 15 段走线大幅拉伸，触发间距/线宽违规 |
| `ic_R9` | 3 | 0 | 局部间距冲突 |
| `ic_C11` | 4 | 0 | 局部间距冲突 |
| `ic_R12` | 1 | 0 | 局部间距冲突 |
| `ic_R10` | 10 | 0 | 局部间距冲突 |

这不是"工具没做成"，而是真实约束：Δ 位移越大，铜被拉伸后越容易撞到既有走线/铺铜边界。闭环的价值就在于**它自己发现了这一点并回滚**，而不是把 5 条坏改动也算成"优化成功"。

## 4. 为什么不是 `raw`：WORSE 证据（`out/layout-apply/run1`）

同一块板、同样的 8 条建议、只挪器件不动铜：

- 8 条全部"应用成功"（位置、保存、重开都验过），但重开后 DRC **0 → 120** 条：
  `copperThickness1oz|Safe Spacing` 70 条、`Common|No Connection` 48 条、`otherClearance|Other Spacing` 2 条。
- 信号 MST 30,062 → 28,291 mil（−1,771 mil）——**线长指标看起来更好，但板子是断的**。
- 判定 **WORSE**（退出码 2）。

这条证据是 P0 的关键反例：只报"线长下降"会把一块废板包装成优化成果。现在判定函数先看 DRC 增量、再看连通性、最后才看线长，顺序不能反。

## 5. 自动化布局接口的失败记录（未盲试）

- 当前 EDA 模式：`lceda-pro.exe mode query` → **HALF_OFFLINE**（`mode switch` 亦受限，在线模式不可变）。
- `pcb_Document.startAutoLayout` / `autoLayout`：演示工程返回"引擎拒绝或画布未就绪"；对讲机副本会话直接崩溃退出码 `-1073741819`（`0xC0000005`，访问冲突）。
- 只记录、不复试：崩溃属于宿主进程级别的失败，反复重试只会覆盖现场。替代路径即本文的「器件位移 + 铜跟随 + DRC 闸门」，不依赖自动布线引擎。

## 6. 实现要点

- `src/layout-audit.mjs`：新增 `buildLayoutModel(text)` 导出，把 `.epcb2` 解析成带**绝对坐标焊盘**的模型（器件原点 + 焊盘相对偏移）。
- `src/layout-plan.mjs`（纯函数，无 EDA 依赖）：
  - `planMoves()` 把离线建议变成受约束的位移计划（`maxMoves / maxMove / minMove / clearance / edgeMargin`，跳过原因：`component-not-found`、`locked`、`below-min-move`、`over-max-moves`、`out-of-board-margin`、`clearance-conflict`）；
  - `computeCopperCarry()` 给出"哪些走线端点/过孔落在某个器件焊盘上"的归属（用于报告与统计）；
  - `judgeLayoutResult()` 三态判定：DRC 增加/新规则 → WORSE；连通性变化 → WORSE；信号 MST 增加 → WORSE；没跑完 → NOT_COMPLETED。
- `scripts/apply-layout.mjs`：复制工程 → 离线计划 → 写回会话（逐条：先读器件当前焊盘中心，挪器件，再按**几何**把端点落在这些焊盘上的走线/过孔一起平移；然后跑 DRC，变差就整条回滚并再测一次）→ 新会话重开复检（位置/DRC/网表）→ 离线重审保存后的 `.epcb2` → 判定与报告。
- 为什么按几何而不是按 `primitiveId`：写回过程中编辑器会**拆分/合并/回收**走线图元（实测对讲机副本走线数从 216 变 218，一条 +5V 长线被拆成两段，旧 id 失效）。按"焊盘中心命中端点"匹配才稳定。
- 安全边界：`runCode()` 只关闭同一路径、`origin=cli` 的会话；**从不触碰 `origin=user` 的 GUI 会话**；所有写操作都在 `out/` 副本内。

## 7. 边界（不夸大）

- 只做**器件平移 + 端点平移**：不重新布线、不重新铺铜、不重算飞线/等长、不做推挤（push & shove）。
- 间距保护用器件包围盒 + 固定 clearance，不是真实 DRC 规则；异形板框、keepout、丝印、热与机械应力都未检查。
- 闸门用"违规总数或任一规则计数变多"判定变差，属于保守策略：等量但换了规则的改动会被当成"没变差"放行，最终仍由新会话复检兜底。
- 结论只对**这块板、这次 8 条建议**成立，不能外推成"任何板都能自动优化"。

## 8. 后续

- P1（PCB 修复建议）需要至少一块**真有 PCB 侧缺陷**的样本才能演示"自动修复 → 重开复查"；现有对讲机与水板 PCB 均 0 条 DRC、0 条网表差异，只能验证"无误报"，无法验证"能修复"。
- 想让 carry 策略在更大位移下存活，需要布线段落级的连接拓扑（而非只看端点坐标），或接入推挤/重路由 —— 属于下一阶段，不在本轮承诺内。