# v0.4.0 调查工作台验证（2026-12-05）

环境：Windows、Node v24.22.0、嘉立创EDA专业版 4.1.126。本文保留公开演示电路的检查与恢复事实；内部开发材料不公开。

## 已验证

- 正式回归 `npm test`：**255 项通过，0 失败**；相对原提交 195 项，新增 60 项。不是 out/ 探针带来的计数。另修正兆欧 M 与毫欧 m 的解析，避免电阻分压采用错误数量级。
- 干净克隆和发布包分别复验。测试入口避开 Node 的自动发现命名，原生 .enet 固定 LF，克隆后归档摘要一致。发布包复验暴露 Windows 短暂占用导致的 EPERM；补充保留旧目标的有限重试和持续占用拒绝测试后重新验证。
- 最终干净克隆：**255/255**；不含厂商 PDF 的源码发布包：**254 通过、1 项明确跳过、0 失败**。跳过的仅为手册副本哈希归档检查；发布包 `verify-demo` 与定位检查同样通过。
- 七个整板可信门案例均退出 0；`check-detection` **7/7**；`verify-demo` 复核 **25** 份既有证据，唯一目标引脚变化与重开网表一致。这些是已看过的回归，不能当成新留出集。
- 实际 MCP stdio 握手、九个工具枚举、加载真实原生导出、核验 U1.18、拒绝未授权工具、关闭会话均通过自动化接口测试；模型协议测试使用 mock，不冒充真实模型。
- 原生工程均先验证复制摘要，再只打开副本，最后核对原件摘要；四案都未变化。下面是最终代码实际运行 `scripts/diagnose.mjs` 同一流程的结果：

| 工程 | 器件/网络 | 约束问题 | 规则风险 | 待确认 | 原理图/PCB DRC | 结论 |
|---|---|---|---|---|---|---|
| demo | 2 / 4 | 1 | 2 | 2 | 5 / 0 | ISSUES_FOUND |
| 对讲机 | 46 / 34 | 0 | 0 | 19 | 0 / 0 | REVIEW_REQUIRED |
| case-09 | 5 / 3 | 0 | 0 | 1 | 0 / 4 | ISSUES_FOUND |
| case-10 | 5 / 3 | 0 | 0 | 1 | 0 / 1 | ISSUES_FOUND |

demo 的约束问题与规则上拉风险是同一个根因，不能相加。自主适用规则还读到原生 U1.8 EN 空网络；它是演示工程的额外未接引脚事实，不把原“修复后演示”当成整板干净样例。对讲机的 19 项是证据缺口，不是 19 处缺陷。

case-09 保留原生逐脚差异，包括 C901.1；case-10 保留 `Safe Spacing` 的对象、层、坐标和原始解释。原生 PCB 违规和 PCB-only 差异都阻止通过，缺导出或缺图页也阻止通过。完整对象和实际 SHA-256 见 [配套证据索引](../logs/autonomous-diagnosis-2026-12-05.json)。

## 保存、重开、拒绝与恢复

最终代码运行原 demo 的 plan → apply：只批准 R1.1 `5V → 3V3`，一条保留，目标电气发现 **1 → 0**，原理图 DRC **5/53 → 3/51**，每项闸门通过，原件摘要不变。因原生告警仍在，停止原因是 **REVIEW_REQUIRED，退出 3**，没有宣称整板 SOLVED。落盘屏障实际返回 `ok:true`，随后关闭、新开会话并重新导出。

过期运行代码摘要的旧方案实测在创建新输出目录前拒绝。方案内容篡改、配置/profile/代码摘要变化、输出重叠、未拥有目录、并发、复制摘要不符、复检异常、坏恢复点、中断日志均有单元回归。

另外执行了真实保存后的故障注入：`changePinNet` 完成保存和落盘后，复检阶段故意抛 `INTENTIONAL_POST_SAVE_EXPORT_FAILURE`。事务回滚后目录摘要逐字节一致，重开导出证实 R1.1 回到 `5V`，原件未变化。

多步实验是明确标注的**注入变体**，不是新独立样例：从演示工程副本用 EDA API 加入一条上拉与静态负载支路，形成两条独立上拉风险。初次第一步即因新告警对象被拒绝；后一次第一步保留、第二步因 `SHOWDANDLING` 新对象被拒绝并恢复第二步。因此本轮**没有达到“真实多步至少两步均被接受”**。不放松逐对象 DRC 闸门，也不调整检测规则来刷成功率。后续需用几何/对象身份依据解释这类原生对象变化，证据不足就继续拒绝。

## 模型与隐私

本轮原生工程结果全部标为 `LOCAL_ONLY`。没有完成有效凭据下的真实模型调查；旧版模型解释测试不计作新调查循环通过。真实 tool-calling、陌生板准确率和弃权质量均**待验证**。

默认分享包实测只含 REPORT.md、report.json、files.json（及 zip），没有原件路径、网表或模型文本。`--full-evidence` 与 `--include-project` 分开显式选择。新发布包不含许可未核实的厂商 PDF；来源、版本与 SHA-256 留在索引。

## 重现

```powershell
npm test
node scripts/check-detection.mjs
node scripts/verify-demo.mjs
node scripts/diagnose.mjs docs/demo/before-project/boardguard-pullup-demo-20261203.eprj3 --config configs/demo.config.json --out out/diagnosis/example
node scripts/diagnose.mjs samples/real-projects/intercom/嘉立创工程.eprj3 --config configs/intercom.config.json --out out/diagnosis/intercom
node scripts/agent-run.mjs docs/demo/before-project/boardguard-pullup-demo-20261203.eprj3 configs/demo.config.json --out out/agent-run/example
# 阅读生成的方案后，显式批准副本实验：
node scripts/agent-run.mjs docs/demo/before-project/boardguard-pullup-demo-20261203.eprj3 configs/demo.config.json --out out/agent-run/example --apply out/agent-run/example/repair-plan.json
```

`native/` 是导出阶段中间报告，最终诊断以 `diagnosis.json` 为准。原生 DRC 与网表没有伪造；工作电压来自调用方配置，不是实测。

仍缺：新独立留出集、实物标签、有效凭据下的真实调查模型、第二台电脑、两步均被接受的真实多步闭环。未知器件的手册不会自动变成可信参数；负电源、隔离供电、固件状态、热/EMC 与实物焊接不在当前证明范围。含仓库、凭据或目录联接的工程根目录会拒绝整体复制，应使用独立工程目录。
