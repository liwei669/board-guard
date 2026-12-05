# 电赛模块3（MP4573 + MP20051）95 条网表差异分类：全部可归因，未发现连通性差异

## 0. 结论先写

P2 统计里这块板的 `ISSUES_FOUND` 全部来自 `pcb.findings` 的 95 条原理图↔PCB 网表差异（电气规则 5 次检查、0 命中）。本轮把这 95 条逐条拆开，**没有找到任何一条真实的连通性差异**：95 条全部来自四类「网表表达方式不同」，另加 46 条同网络的连带记录。

| 类别 | 条数 | 说明 |
| --- | ---: | --- |
| 两极元件 1/2 脚在 PCB 上对调 | 38 | 19 个器件 × 2 脚，非极性电阻/电容，电气等价 |
| 同网络连带（互换/多焊盘/改号引起的网成员差异） | 46 | 同一网络上未互换的引脚被逐脚比较连带报出 |
| 接插件位号变更 | 9 | `3.3V`→`U27`、`IN`→`VIN`：3 条 PIN_MISSING + 4 条 PIN_EXTRA + 2 条 COMPONENT_MISSING |
| 封装多出焊盘（原理图符号无对应脚） | 2 | U1 的 9/10 脚（EP/GND），PCB 接 GND |
| **无法归因的残余差异** | **0** | 端点校验与逐网成员校验均为 0 差异 |

同时有两条**原理图侧需要作者确认**的问题（不是 PCB 错误，也不是工具误报）：

1. 位号 `3.3V` 的 XH254 插座第 2 脚在原理图里悬空（net 为空串），PCB 上同一位置（改号 `U27`）把它接在 GND 上——原理图漏接。
2. U1（MPQ4576，FCQFN12L/2.5×3 mm）原理图符号只有 10 个脚，PCB 封装有 12 个焊盘，9/10 脚接 GND——符号缺 EP/GND 脚。

这 95 条在 P2 汇总里仍然记「无法判定」：本报告证明的是**两块网表在电气连通性上等价**，不是「板子没问题」，也不是「工具误报」。

## 1. 被分析对象与复跑命令

| 项 | 值 |
| --- | --- |
| 工程 | `【电赛模块3】50V转5V&3.3V MP4573MP20051` |
| 来源 | <https://lceda.cn/mps-core-source-square/mp4573-mp20051>（GPL-3.0，仅本地审查，工程不入库） |
| 工程 SHA-256 | `d15158356d4bd99efee720efadddbb4e66ebd6ac278d48c054bb7d3cdfa0af3e` |
| 配置 | `configs/samples/mps-4573-20051.config.json`（`rails`：GND=0、VIN=50、VOUT=5、VOUT1=3.3；`pcbDiff.mechanicalDuplicates: ["U22"]`） |
| 报告 | `out/p2-normal-boards/reports/mps/【电赛模块3】50V转5V&3.3V MP4573MP20051.review.json` |
| 原理图网表 | `out/p2-normal-boards/reports/mps/…-sch-0.enet`（44 器件 / 19 网络） |
| PCB 网表 | `out/p2-normal-boards/reports/mps/…-pcb-0.enet`（48 器件，其中 4 个是同号 `U22` 安装孔，跳过机械件后 44 器件 / 19 网络） |

复跑（`out/` 不入库，两个 `.enet` 需要这次运行落盘；工程 SHA-256 用于核对是不是同一份输入）：

```powershell
# 1) 重跑审查，同时把网表落盘
node scripts/review-project.mjs <工程.eprj3> configs/samples/mps-4573-20051.config.json out/p2-normal-boards/reports/mps --dump-netlists
# 2) 重新分类（退出码 0 = 差异全部可归因，2 = 存在无法归因的残余差异）
node scripts/netlist-diff-classify.mjs `
  --schematic "out/p2-normal-boards/reports/mps/【电赛模块3】50V转5V&3.3V MP4573MP20051-sch-0.enet" `
  --pcb "out/p2-normal-boards/reports/mps/【电赛模块3】50V转5V&3.3V MP4573MP20051-pcb-0.enet" `
  --mechanical U22 --label "电赛模块3 MP4573+MP20051DQ" --json out/mps-diff-classification.json
```

本次实际输出：`逐脚差异 95 条（PIN_MISSING 3 / PIN_EXTRA 6 / NET_MISMATCH 84 / COMPONENT_MISSING 2）`，`归因 connector-rename=9, net-membership(…) 合计 46, two-pin-swap=38, footprint-extra-pad=2`，残余 0。

## 2. 95 条怎么来的

`src/pcb-diff.mjs` 是逐脚比较：同一位号同一脚号的网络名不同就报一条。它对「网络成员」也敏感——一个网上只要有一脚不同，这个网上**所有**引脚都会被各报一条。所以 19 个两极元件互换 38 脚，会连带把同一网络里其余正常引脚也报出来；接插件改号则表现为「原理图器件缺失 + PCB 器件多出」。

| 归因 | 条数 |
| --- | ---: |
| `two-pin-swap`：互换器件自己的两个脚 | 38 |
| `net-membership(pin-swap)`：同网络其余引脚 | 20 |
| `net-membership(connector-rename+extra-pad+pin-swap)`：GND 网 | 16 |
| `net-membership(connector-rename+pin-swap)`：VOUT1/OUT 网 | 10 |
| `connector-rename`：接插件改号 | 9 |
| `footprint-extra-pad`：U1 多出焊盘 | 2 |
| **无法归因** | **0** |

## 3. 逐类明细

### 3.1 网名体系不同（19 对一一对应，其中 16 对改名）

原理图侧大量网络还是 EDA 自动名（`$1N…`），PCB 侧网名取自「该网某个引脚的名字」（如 U1 的 `BST`/`SW`/`PG`）。改名的 16 对：

| 原理图网 | PCB 网 | 类型 |
| --- | --- | --- |
| `$1N10` | `CCM/SYNCO` | 改名 |
| `$1N11` | `PG` | 改名 |
| `$1N12` | `FB1` | 改名 |
| `$1N13` | `VO` | 改名 |
| `$1N14` | `VCC` | 改名 |
| `$1N16` | `BST1` | 改名 |
| `$1N17` | `BST` | 改名 |
| `$1N18179` | `EN/SYNC` | 改名 |
| `$1N2` | `SW` | 改名 |
| `$1N36` | `NETQ1` | 改名 |
| `$1N4` | `FREQ` | 改名 |
| `$1N5294` | `NC` | 改名 |
| `$1N5362` | `EN` | 改名 |
| `$1N5440` | `FB2` | 改名 |
| `$1N9` | `FB` | 改名 |
| `VOUT1` | `OUT` | 改名 |
| `GND` | `GND` | 同名 |
| `VIN` | `VIN` | 同名 |
| `VOUT` | `VOUT` | 同名 |

映射不是猜的：U1（10 个已连脚）和 U2（9 个已连脚）是「三脚以上、不可能整脚对调」的锚点，它们先固定了 15 对映射；剩下的 4 对由两极元件按脚位传播补齐，最后 19 对一一对应、无冲突、无遗漏。

### 3.2 两极元件 1/2 脚对调（19 个，电气等价）

| 器件 | 原理图脚序（1 / 2） | PCB 焊盘序（1 / 2） |
| --- | --- | --- |
| C1A | GND / VIN | VIN / GND |
| C1B | GND / VIN | VIN / GND |
| C3 | GND / `$1N14` | VCC / GND |
| C13 | VOUT / GND | GND / VOUT |
| C13A | VOUT / GND | GND / VOUT |
| C14 | VOUT / GND | GND / VOUT |
| C15 | VOUT1 / GND | GND / OUT |
| C16 | VOUT1 / GND | GND / OUT |
| C17 | `$1N5362` / `$1N5294` | NC / EN |
| C18 | VOUT1 / GND | GND / OUT |
| C19 | VOUT1 / GND | GND / OUT |
| R3 | `$1N13` / VOUT | VOUT / VO |
| R4 | `$1N13` / `$1N12` | FB1 / VO |
| R5 | GND / `$1N12` | FB1 / GND |
| R6 | `$1N12` / `$1N9` | FB / FB1 |
| R7 | `$1N36` / `$1N4` | FREQ / NETQ1 |
| R11 | GND / `$1N36` | NETQ1 / GND |
| R24 | `$1N5362` / VOUT | VOUT / EN |
| R26 | `$1N5440` / GND | GND / FB2 |

这些全是电阻/电容，1、2 脚对调不影响电气。注意 **D1、D2 两个二极管没有对调**（`D1`: GND/`$1N18179`，`D2`: K=VIN/A=GND，两侧脚序一致）——说明不是整板统一镜像，而是这批 R/C 封装库的焊盘 1/2 与符号脚序定义不同；极性件的方向仍然是对的。

### 3.3 接插件位号变更（2 处）

三颗 XH254 插座（`WAFER-XH254Z-2A`，立创 C7432682）两块网表里都在，但其中两颗位号不同：

| 原理图位号 | PCB 位号 | 原理图连接 | PCB 连接 | 备注 |
| --- | --- | --- | --- | --- |
| `5V` | `5V` | VOUT / GND | VOUT / GND | 一致 |
| `IN` | `VIN` | VIN / GND | VIN / GND | 仅改号 |
| `3.3V` | `U27` | VOUT1 / **悬空** | OUT / GND | 改号 + 补接 GND |

这解释了 9 条：`3.3V.1`、`IN.1`、`IN.2` 三条 PIN_MISSING，`U27.1`、`U27.2`、`VIN.1`、`VIN.2` 四条 PIN_EXTRA，以及 `3.3V`、`IN` 两条 COMPONENT_MISSING。

### 3.4 U1 封装多出焊盘（2 个）

U1 是 `FCQFN12L/2.5X3MM`：原理图符号只有 1–8、11、12 共 10 个脚（7 脚为 GND），PCB 封装有 12 个焊盘，**9、10 脚接 GND**。这是符号省略了 EP/GND 焊盘，PCB 侧连接正确。逐脚比较会把这两脚报成 PIN_EXTRA，并让 GND 网的成员数多出 2，因此 GND 网 16 条里也含这一因素。

### 3.5 同网络连带（46 条）

网络成员一变，同网其他正常引脚也会被各报一条。按网分布：

| 网络（原理图 → PCB） | 连带条数 |
| --- | ---: |
| GND → GND | 16 |
| VOUT → VOUT | 9 |
| VIN → VIN | 6 |
| VOUT1 → OUT | 4 |
| `$1N5440` → FB2 | 3 |
| `$1N14` → VCC | 2 |
| `$1N12`/`$1N13`/`$1N9`/`$1N4`/`$1N5362`/`$1N5294` | 各 1（共 6） |

## 4. 给作者的可确认清单

1. **19 个 R/C 的封装焊盘 1/2 与符号脚序相反**（清单见 3.2）。请确认这是封装库定义差异、丝印与实物极性无问题；其中 C1A/C1B/C13/C14/C15/C16/C18/C19/C3 是电容，R3/R4/R5/R6/R7/R11/R24/R26 是电阻，D1/D2 未对调。
2. **U1 符号是否要补 9/10 脚**（QFN 的 EP/GND）。现在 PCB 上 9/10 接 GND，原理图符号没有这两脚；若要 ERC/网表与封装完全对齐，建议补脚并接到 GND。
3. **`3.3V` 输出座第 2 脚在原理图里悬空**，PCB 上（`U27`）已接 GND。请确认原理图是否漏画这根 GND；若漏画，原理图导出、BOM 与实物会不一致。
4. **`IN`→`VIN`、`3.3V`→`U27` 的位号变更是否有意**。这会影响 BOM 位号、装配图和维修文档；若不是有意改名，建议原理图与 PCB 统一。

## 5. 判定方法（可复核）

`src/netlist-diff-classify.mjs` 不看网名猜测，按连通性重建映射，全部证据可追：

1. **同名证据**：同一 `位号.脚号` 两侧网络名相同 → 记录一对映射。
2. **锚点证据**：两侧都已连 ≥3 脚的器件（U1、U2）不可能整脚对调，用它们的脚固定映射（本板 15 对）。
3. **两极传播**：已知一脚的映射，按脚位推出同一两极元件另一脚的网络，直到不动点（补齐 4 对）。
4. **对调判定**：映射确定后，若某两极元件 PCB 1 脚所接网络正是原理图 2 脚该接的，则判为脚序对调；只有两脚集合完全互换才判，否则留作残余。
5. **位号匹配**：只在两侧各缺一个器件、总脚数相同、逐脚网络都能对上时才认定改号；并把「仅 PCB 连接」的脚单列（本板 `U27.2`）。
6. **双重校验**：端点级（每个 PCB 引脚都必须落在映射预测的网络上）+ 网级（每一对映射网的引脚集合，归一化改号/脚序/多焊盘后必须完全相等）。本板两项均为 0 差异。

反例回归在 `tests/netlist-diff-classify.test.mjs`（10 项，含「PCB 上把两个网并成一个」「某个脚挪到别的网」「三脚器件整脚对调」三种必须报残余的情形），保证这个分类器不会把真实差异解释掉。

## 6. 边界与这轮不改的东西

- **不改核心规则**：`src/pcb-diff.mjs` 的逐脚比较逻辑一字未动，95 条仍按原样出现在报告里；新增的 `src/netlist-diff-classify.mjs` + `scripts/netlist-diff-classify.mjs` 是**只读解释层**。
- **不判定板子好坏**：本报告只证明「两张网表在连通性上等价（差异均为网名/脚序/位号/符号缺脚）」，不替作者判断电气设计是否正确。
- **P2 口径不变**：这块板仍是「2 个器件命中 profile / 5 次确定性检查 / 0 命中 / 95 条网表差异无法判定」；本轮只是把「无法判定」拆成了可确认清单。
- **是否放宽工具**是另一个决定：若要减少这类噪声，需要让比较对「两极元件脚序无关」「符号缺 EP 脚」宽容；那会改变 `ISSUES_FOUND` 的口径，需要单独评估，本轮不动。
- 两个 `.enet` 落在 `out/`（`.gitignore` 排除），可复跑；工程用 SHA-256 标识，不把第三方 GPL 工程收进仓库。