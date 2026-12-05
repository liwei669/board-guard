# 从工程事实出发的只读电路调查

v0.4.0 把调查与解释分开：模型可以选器件、追网络、取已核实参数并提出新疑点；已确认约束问题必须由本次工具核验产生。原来的十二条规则继续使用，其结果单列为规则风险。两组结果可能指向同一根因，不能相加当作缺陷总数。

## 使用

```powershell
# 无配置也能读真实工程、跑原生检查、生成缺失条件清单
node scripts/diagnose.mjs "D:/boards/controller/controller.eprj3"

# 已有工况配置：检查真实工作电压和参数约束
node scripts/diagnose.mjs "D:/boards/controller/controller.eprj3" --config configs/controller.json --out out/diagnosis/controller

# 已导出的原生网表：不含原生 DRC，不能整板放行
node scripts/diagnose.mjs docs/demo/before.netlist.json --config configs/demo.config.json

# 显式选择模型才发送设计连接；凭据沿用现有环境变量
node scripts/diagnose.mjs "D:/boards/controller/controller.eprj3" --config configs/controller.json --provider deepseek --max-rounds 12
```

输出包含 `diagnosis.json`、`diagnosis.md`、`config-draft.json`。原生工程另有 `project/` 副本和 `native/` 原生 DRC/网表。默认每次使用独立目录；显式复用时只接受本工具拥有的目录，同一目录不能并发运行。输入和输出不能互相包含，目录联接与凭据文件不能整体复制。仅打开副本，检查原件逐文件摘要前后一致。

模型状态 `LOCAL_ONLY` 表示未请求模型；`MODEL_NOT_CONFIGURED` 表示缺少配置；`COMPLETED` 仅表示完成有界工具调查。模型故障、预算耗尽、无效回复和取消均保留为未完成。模型失败不会删除已找到的问题。原生检查最多等待 420 秒；取消对正在进行的原生检查不是即时的，等待其结束后才能完成清理。

## 核验依据

完整原生连接图是共同事实源。`reviewScope` 只限制结论和修复对象，范围外器件仍占地址、加载网络、阻止不安全提案，仍可查询。

工具提供器件清单、全部引脚、网络分页、跨电阻追踪、手册参数、约束核验和进度。追踪只表示拓扑，不宣称导通、电压或电流。没有状态模型的主动负载会阻止直流节点电压推断。支持核验符号映射、推荐供电范围、输入上限、栅源偏置，以及有来源的接口连接要求。

接口要求可以超出现有十二条规则，但必须由调用方提供来源，模型不能发明。例如：

```json
{
  "rails": { "GND": 0, "LOGIC": 3.3, "AUX": 5 },
  "connectionContracts": [{
    "id": "uart-host-rx",
    "from": { "component": "J1", "pin": "2" },
    "to": { "component": "U1", "pin": "31" },
    "relation": "same-net",
    "source": "设备接口规范 v1.2，第 4 页：主机 RX 接控制器 TX"
  }]
}
```

示例只描述格式，必须核对实际器件与引脚。`defaultStates: {"Q1":"off"}` 声明默认关断意图，不能替代栅源电位、阈值和驱动状态证据。

已加载 profile 是人工核实参数的来源；未知器件不自动升级为可信参数。网名中的 5V/3V3 只生成未接受线索。供电范围采用推荐条件，绝对限值与 VIH 的意义分开。电阻计算采用输入高阻、无钳位、稳态假设，不证明瞬态或实物电压。负电源域、隔离/浮地供电、固件模式、动态驱动能力、RF/EMC/热及实物接线仍需进一步证据。

## Agent 宿主

`node scripts/mcp-server.mjs` 暴露九个只读工具，旧六个保留。新增：

| 工具 | 作用 |
|---|---|
| `boardguard_start_diagnosis` | 加载副本或真实导出，返回 sessionId、证据与缺口 |
| `boardguard_diagnosis_query` | 以 sessionId 调用 inventory / inspect_component / inspect_net / trace_pin / datasheet_evidence / verify_constraint / review_progress |
| `boardguard_close_diagnosis` | 释放驻留状态 |

最多四个会话，闲置三十分钟过期，每会话最多五百次查询。查询只能引用已加载工程，不能传代码、文件路径、阈值或写回命令。模型 API 调查默认十二轮/四十次工具调用，最终已确认 ID 必须来自本次证据仓库。候选保留为待核实；模型不能隐藏本地核验结果。

## 修复与隐私

`agent-run` 默认只出方案，显式 `--apply` 才改副本。v2 方案绑定整个方案、原件清单、配置、profile 和运行代码摘要；变化后须重新生成。每次运行记录 CLI 批准步骤和时间，不伪造批准人。每步包含保存、落盘屏障、关闭、重开、原生导出和闸门；失败恢复并核对摘要，中断日志在下次运行恢复。原生 DRC、PCB 差异或检查缺口都会阻止宣称整板已通过。摘要不是签名，不抵御同一系统权限的恶意进程。

指定 `--provider` 会发送器件清单、网络名、配置与工具查询结果到指定端点，不发送原生文件、PDF、凭据。失败请求也计入“已尝试发送”；HTTP 错误正文不回写日志。

分享结果用 `node scripts/collect-report.mjs <运行目录>`，默认只导出枚举、计数和布尔值。`--full-evidence` 才包含完整证据，另加 `--include-project` 才包含工程与快照，分享前自行检查。厂商 PDF 不属于 Apache-2.0 代码授权；再分发许可未核实的新发布包不含 PDF，保留 `docs/datasheets/sources.json` 来源和摘要。

## 验证口径

`npm test` 明确选择 `tests/*.test.mjs`，避免 out/ 探针抬高计数。干净源码快照也运行 `node --test`。原生实测与模型 mock 分开记录，见 [本轮记录](integration/2026-12-05-autonomous-diagnosis.md)。没有新的独立留出集与实物标签，不发布全板准确率；以前看过的样例只算回归。
