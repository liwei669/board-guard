# 独立验证样例的公开复核

> 隐私发布修订：本文保留原始验证过程的技术事实；内部交接、审批记录与本机路径不属于公开材料。当前样例经过账户元数据脱敏，原始导入曾逐字节核验，但当前公开副本不是原始交付的逐字节副本。公开 manifest 与 provenance 分别记录变更和摘要。

公开 6 个声明缺陷案例与 1 个未布线布局工程，输入、预期位置和来源保存在各 samples 目录。运行 `node scripts/check-detection.mjs` 应为 7/7；case-06/07/08 另走固定案例期望门。case-09 保留 C901.1 的连接差异，case-10 保留一项 Safe Spacing，未布线布局板原生记录为 157 项 No Connection。

## 9. 集成结果（2026-12-04 18:1x，公开适配结果）

下列为公开样例的适配与检查路径。原始摘要保留用于来源追踪；账户元数据脱敏后使用新的公开副本摘要。

| 事项 | 结果 | 可复验入口 |
|---|---|---|
| 逐字节导入 | `samples/case-05…10/`、`samples/layout-optimizable/`；135 个文件 SHA-256 与字节数全部一致，无清单外文件 | `node --test tests/independent-samples.test.mjs` |
| 来源留痕 | 每例 `provenance.json`：作者、交付目录、清单 sha256、交付文件 sha256、适配文件与规则 | `samples/case-08/provenance.json` |
| 交付文件不改 | 交付 `config.json`/`expected.json` 原样保留；仓库侧另建 `review.json`（= 交付配置 + 显式 `rules`） | `samples/case-08/review.json` |
| 整板可信门 | case-06/07/08 三条通过 `check-case`（语义未改，仍要求 `unverified` 为空） | `node scripts/check-case.mjs case-08` |
| 定位命中门 | case-05、case-09、case-10、layout-optimizable 与 06…08 共 7/7 通过；`unverified` 只能按案例逐条声明 | `node scripts/check-detection.mjs` |
| case-08 缺口 | 新增第 10 条规则 `TRANSLATOR_DIRECTION_STRAPPED`：方向脚直连声明轨 + 对侧网络存在建模输出脚 ⇒ 方向反了 | `node --test tests/translator-direction.test.mjs` |
| 布局位号 | `layout-audit` 改为用 PCB 网表 `props.Designator` 关联 `.epcb2` 的 Unique ID，建议里的 `gge43` 变回 `D1125/R1146` | `node --test tests/layout-audit.test.mjs` |

**仍未满足、继续如实写着的部分：**

1. **case-09 仍是 1 根因 → 7 条引脚级 finding。** 逐引脚网络签名比较的固有粒度，尚未做根因聚合；定位命中门声明了根因条目并允许额外条目，没有把多报说成一处。
2. **布局工程不能当 DRC 闭环样本。** 它的 157 项 DRC 全部是 `No Connection`（49 器件 / 33 网络 / 0 走线过孔铺铜），只能证明“布局规划链路在一份完整真实工程上跑得通”。
3. **真实 PCB 缺陷修复建议仍缺样本。** 六个案例里只有 case-09 是 PCB 网表缺陷、case-10 是原生 DRC 间距错，都还没有对应的写回→重开→复检演示。
4. **六家宿主未实测。** 仍是只有 Codex CLI 的只读 `info` 记录；豆包/DeepSeek 只有本仓库自己的 API 实测，不算宿主接入。
5. **方向脚规则只覆盖“静态硬接”。** 动态换向、三态总线、未建模驱动器都报 `UNVERIFIED_DIRECTION_PINS`，不猜。

回归：`node --test` 104/104；上面的 `check-case` / `check-detection` / 两个测试文件都可随时重跑。
