# 操作演示视频 · 录制脚本（约 6–8 分钟）

目标观众是评委：想看**真的能跑、真的能定位、结论有依据、边界不吹**。整段不需要剪辑技巧，
所有命令都在本仓库根目录执行，屏幕上打出来的就是证据；录完把命令与产出的报告一起放进视频简介。

## 0. 录制前 30 秒准备（不录）

```powershell
cd C:\BoardGuard
git pull
node --test                     # 应为 115 通过 / 0 失败
node scripts/verify-demo.mjs    # 应为 EVIDENCE_REPLAY_VERIFIED，退出 0
```

确认：

- 嘉立创EDA专业版已安装（默认 `C:/Program Files/lceda-pro/lceda-pro.exe`，可用 `LCEDA_CLI` 覆盖）。
- 录屏分辨率 1920×1080，浏览器只开一个标签页放 README（`github.com/liwei669/board-guard`）。
- 桌面清理：关掉与本次无关的窗口；`out/` 里旧产物可以先删掉，避免和本轮混淆。
- 录屏工具开 1080p/30fps，鼠标点击加高亮。

## 1. 开场（约 40 秒，对着 README）

- 一句话：投板前的 AI 电路审查 Agent —— 读嘉立创EDA真实工程，按手册定位电气错误，
  给出能落到工程里的修改，改完再复查。
- 指出 README 的 `## 项目状态` 与 `## 测试案例` 表：十二条确定性规则、两道判定门（整板可信 / 定位命中）、
  独立交付样例已逐字节入库。
- 明确边界（很重要，评委反感吹）：只有被器件 profile 建模的部分才给电气结论，其余报“待确认”。

## 2. 真实工程：一条命令跑完打开 → 真实 DRC → 导网表 → 审查（约 2–3 分钟，核心）

运行（终端字体放大到 16–18pt）：

```powershell
node scripts/review-project.mjs docs/demo/before-project/boardguard-pullup-demo-20261203.eprj3 configs/demo.config.json out/video-before
```

边跑边讲（命令会打开嘉立创EDA专业版，中途别抢鼠标）：

1. 脚本打开 `.eprj3` 工程，依次原理图 DRC → 导出网表 → PCB DRC → 导出 PCB 网表 → 网表一致性检查。
2. 结合 EDA 窗口指出原理图里 R1 与 U1.IO4 的位置。
3. 打开产出：`out/video-before/boardguard-pullup-demo-20261203.review.md`，逐条念：
   - 定位：`R1` 把 `U1.IO4` 所在的 `I2C_SDA` 上拉到 `5V`，而 U1 由 3.3 V 供电；
   - 依据：ESP32-C3-MINI-1 手册 VIH 上限（表 6-3，3.3 V 供电时 3.6 V）；
   - 修复建议：把 R1 的一端从 `5V` 改到 `3V3`（给出引脚级改法，而不是“请检查”）。
4. 说明这一步是**真机 EDA 操作**，不是读存档：报告里的 DRC 计数与网表 SHA 都是这次跑出来的。

预期输出（2026-12-04 19:2x 本机实测）：`status: ISSUES_FOUND`，`audit.findings` 1 条（`PULLUP_RAIL_TOO_HIGH`，R1/U1.IO4），`audit.proposals` 1 条（R1.1 `5V`→`3V3`），退出码 **2**（表示“发现问题”，不是失败）。

两个如实说明，别漏：

1. **演示工程的 PCB 是空的**：`pcb` 段会报 `Expected a nonempty JLCEDA 2.0.0 netlist with a components object.`。现场说明“PCB 一致性在真实对讲机工程上验证过，报告见 `docs/integration/pcb-review.md`”，不要假装它通过。
2. 原生 ERC 有 5 条 warn（`SHOWDANDLING` 3 条、`CHECKFLOATPIN` 2 条），是警告级，不影响 finding 计数。

## 3. 修复闭环：改完再复查（约 1 分钟）

```powershell
node scripts/review-project.mjs docs/demo/after-project/boardguard-pullup-demo-20261203.eprj3 configs/demo.config.json out/video-after
node scripts/verify-demo.mjs
```

- 念 `out/video-after/…review.md`：`audit.status = SUPPORTED_RULE_PASSED`、`findings = 0`、`proposals = 0`。
- **退出码是 3（REVIEW_REQUIRED），不是 0**：bug 命中全消失，但原生 ERC 还有 3 条 warn（悬空引脚等），所以整体是“待确认”。这是设计出来的行为：DRC 有告警时不冒充通过，现场正好讲清“通过 / 有问题 / 待确认”三态。
- `verify-demo` 说明：前后网表只差 1 个目标引脚；修复后的工程已重开复检；真实 DRC 前后都是 0 条、新增 0 条。
- 强调“修复”的定义：有写回后的工程 + 重开日志 + 前后网表差异 + DRC 增量，缺一不算。

## 4. PCB 层：原理图 ↔ PCB 不一致（约 1 分钟）

```powershell
node scripts/check-detection.mjs case-09 case-10   # 离线比对，不需要打开 EDA
```

- case-09：同一引脚 `C901.1` 在原理图网表是 `FILTER_IN`、在 PCB 网表是 `SUPPLY_5V` —— 板子做出来不是这张图。
  如实说明：按引脚粒度报 7 条、根因 1 处，还没做根因聚合。
- case-10：交付的原生 DRC 报告里 1 项 `Safe Spacing`（走线 ↔ SMD 焊盘），仓库只做核对，不重算间距。
- 补一句真实工程结论的出处：对讲机 46 器件/34 网络、114 引脚比对 0 差异、PCB DRC `passed` 0 条——这是 `docs/integration/pcb-review.md` 里的归档结论，现场不重跑就不假装刚跑过。

## 5. 独立样例与回归：不是只在自己样例上成立（约 1 分钟）

```powershell
node scripts/check-detection.mjs
node --test
```

- 列出 7 个独立案例/工程：6 个是外部作者独立构造后逐字节入库的（`samples/case-05…10`），
  1 个是未布线布局工程。5 处声明缺陷当场命中，1 处（方向脚）是真实漏检——现场展示第 10 条规则
  `TRANSLATOR_DIRECTION_STRAPPED` 与它的手册依据（TI SCES515N Table 7-1，第 14 页）。
- `node --test` 115 项全过；点一句“回归里包含 fresh clone 可复现”。
- 补一句「规则从 10 条加到 12 条」：新增的两条规则 + I²C 地址脚歧义判定，来自一块 86 器件真实板的三处真实缺陷（从 0 命中变成 3/3 命中），报告见 `docs/integration/2026-12-04-water-monitor-delivered-validation.md` 第 7 节；现场贴报告截图即可，不重开那块外部工程。

## 6. 布局（约 40 秒，可选）

```powershell
node scripts/apply-layout.mjs samples/layout-optimizable/exhibit-dimmer.eprj3 --dry-run --netlist samples/layout-optimizable/input/reopened.pcb.netlist.json
```

- 输出 12 条位移候选，位号是真实位号（`D1125`、`R1146`…），判定 `NOT_COMPLETED` 因为只 dry-run。
- **必须补一句**：这块板本身 157 项 DRC 全是 `No Connection`（没布线），只能证明规划链路可用，
  不能当 DRC 闭环样本。

## 7. 收尾（约 30 秒，诚实清单）

念完这几条就结束，不要美化：

1. 六家 Agent 宿主里只实测了 DSH（会话日志里有 `tool/call`），Codex CLI 只做了只读 `info`，其余未实测。
2. 模型层只实测豆包 `doubao-seed-2-1-lite-260915` 与 DeepSeek `deepseek-flash`，不外推其他快照。
3. PCB 修复写回（importChanges/重铺铜/PCB DRC 增量）还没做，只有原理图层的修复闭环。
4. 30 故障 + 20 正常样例的检出率/误报率统计未完成，现有 106 项是回归与独立样例验证，不据此宣传全板检出率。

## 8. 视频简介里要附的链接

- 仓库：https://github.com/liwei669/board-guard
- 模型实测证据：`docs/model/doubao.md`、`docs/model/deepseek.md`、`docs/logs/`
- 独立样例核验与两道门：`docs/samples/independent-validation-2026-12-04.md`
- 本脚本：`docs/demo/video-runbook.md`

## 备用镜头（主流程出问题时）

| 问题 | 备用 |
|---|---|
| EDA 启动慢或弹窗 | 先放 30 秒 README 讲解，再切回终端重跑；不要反复点 EDA 窗口 |
| `review-project` 因会话残留失败 | 关掉 lceda-pro 进程后重跑；仍失败就切到 `node scripts/verify-demo.mjs` + `check-detection.mjs` 的离线证据 |
| 投影字体太小 | 终端放大到 18pt，报告用 VS Code 打开并放大 130% |

## 录制检查表

- [ ] 视频里至少出现一条**真机**运行的 `review-project` 输出（不是存档回放）
- [ ] 出现 `node --test` 的“通过数/失败数”
- [ ] 出现 `check-detection` 的 7/7
- [ ] 出现过手册依据（表号/页码）与具体位号、网络名
- [ ] 结尾的“未做/未实测”四条念出来
- [ ] 视频简介附仓库链接与本脚本路径