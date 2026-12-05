# 数据手册归档

厂商手册不属于本仓库 Apache-2.0 授权范围。公开可下载不代表已取得再分发许可；公开 Git 与发布包均不包含 PDF，仅保留 [来源/版本/摘要索引](sources.json) 和参数证据。本地手册归档不公开，不声称获厂商再分发授权。

下表列出核实 `profiles/parts.json` 时使用的手册文档名，不表示 PDF 已包含在仓库中。使用者可按来源 URL 取得手册并核对记录的摘要。约定：

- 文件名 = 器件型号（同型号不同厂家/封装时加后缀），扩展名 `.pdf`。
- profile 的 `evidence.localCopy` 指向这里的文件，`evidence.pdfSha256` 是该文件的 SHA-256；`tests/part-profiles.test.mjs` 会逐份核对副本存在且哈希一致，副本被替换或篡改会让回归直接失败。
- 手册只作为证据，不参与运行时计算；审查器不解析 PDF。

## 有电气 profile 的手册

| 文件 | 器件 | 手册版本 | 用途 | profile 入口 |
| --- | --- | --- | --- | --- |
| `AP63200.pdf` | AP63200/01/03/05 同步降压（TSOT26） | Diodes DS41326 Rev. 2-2, 2019-01 | VIN 推荐 3.8–32 V、EN 绝对最大 35 V、EN 可悬空 | `manufacturerPart: AP63200`（别名含 `AP63205WU-7`） |
| `AP2112.pdf` | AP2112 600 mA LDO | Diodes DS39724 Rev. 2-2, 2017-06 | VIN 推荐 2.5–6.0 V、绝对最大 6.5 V、SOT25 引脚表 | `manufacturerPart: AP2112`（别名含 `AP2112K-3.3TRG1`） |
| `AO3401A.pdf` | AO3401A P 沟道 MOSFET（SOT-23） | BORN Rev 8, 2014-11 | VGS(th) −0.6…−2 V、VGS ±12 V、BVDSS −30 V；封装图只标 G/S/D | `manufacturerPart: AO3401A` |
| `LM386.pdf` | LM386 音频功放（DIP8/MSOP8） | TI SNAS545C, 2017-05 | 输入绝对最大 ±0.4 V、VS 4–12 V（N-1/N-3/M-1）、引脚功能表 | `manufacturerPart: LM386`（别名 `LM386N-1` 等） |
| `CH224K-datasheet-wch-lcsc.pdf` | CH224K USB PD 受电诱骗芯片（ESSOP10） | WCH《CH224 手册》V2.1 | VDD 片内并联稳压 3.24/3.3/3.36 V、CFG2/CFG3 上限 VDD+0.5 V（CFG1 是 8 V，未纳入） | `manufacturerPart: CH224K` |
| `MPQ4576-datasheet-mps.pdf` | MPQ4576 60 V/600 mA 同步降压（QFN-12） | MPS Rev. 1.0, 2021-06-03 | VIN 4.5–60 V（绝对最大 65 V）、EN/SYNC 绝对最大 6 V | `manufacturerPart: MPQ4576` |
| `MP20051DQ-LF-Z-datasheet-ickey.pdf` | MP20051 1 A 低噪声 LDO（QFN-8） | MPS Rev. 1.2, 2017-03-17 | VIN 2.5–5.5 V（绝对最大 6 V）、EN 高有效 | `manufacturerPart: MP20051DQ-LF-Z`（别名 `MP20051`） |
| `ESP32-WROVER-E-IE-datasheet-v2.4-cn-espressif.pdf` | ESP32-WROVER-E/IE 模组 | Espressif v2.4（中文，2023） | VDD33 3.0–3.6 V、VIH 0.75×VDD–VDD+0.3 V | `deviceName: esp32-wrover-IE-N8R8`（英文 v1.5 副本 `ESP32-WROVER-E-IE-datasheet-ickey.pdf` 用于交叉核对） |
| `SPX3819M5-L-3-3-datasheet-ickey.pdf` | SPX3819 500 mA LDO（SOT-23-5） | MaxLinear Rev. 2.0.5, 2019-12 | VIN 2.5–16 V（绝对最大 ±20 V）、EN 高有效 | `manufacturerPart: SPX3819M5-L-3-3/TR` |
| `LM2596-datasheet-ti-snvs124.pdf` | LM2596 3 A 降压（TO-263-5） | TI SNVS124G, 2023-03 | VIN 4.5–40 V（绝对最大 45 V）、ON/OFF 低有效 | `manufacturerPart: LM2596S-5.0`（别名 `LM2596S-5.0_C347421`） |

## 只归档、不建模的手册

| 文件 | 器件 | 为什么不建模 |
| --- | --- | --- |
| `2N3904-goodwork-sot23.pdf` | 2N3904 NPN（SOT-23，goodwork REV2.0 2025 JAN） | v0.1 没有针对双极型晶体管的确定性规则。建 profile 会把器件从「仅识别族」提升为「已建模」，却没有任何检查真正使用它——那是虚报覆盖面，所以只归档。 |
| `2N3904-changjiang-to92.pdf` | 2N3904 NPN（TO-92，江苏长电） | 同上；三份 2N3904 手册的差异只在封装与厂家。 |
| `2N3904S-hxy-sot23.pdf` | 2N3904S NPN（SOT-23，华旋阳 HXY） | 同上。 |

## 证据边界

- P2 三块真实板卡这六类主控/电源器件的取回过程、来源 URL、取舍理由（例如为什么 MP20051 不用 MPS 的 MPQ20051-AEC1 手册、为什么 LM2596 不用云汉那份纯图片扫描件）单列在 [P2-BOARDS-DATASHEETS.md](./P2-BOARDS-DATASHEETS.md)。

- 手册参数是人工逐页核对的（PyMuPDF 抽取正文 + 页面渲染复核引脚图），不是自动解析；`evidence.extraction` 字段逐条写明核对方式。
- 手册的「推荐工作条件」与「绝对最大额定值」是两回事：`supplyMin/supplyMax` 取推荐范围，`inputAbsMaxVolts` 取绝对最大值。规则在两者上的表述不同（发现 vs 待确认）。
- 记录手册来源不改变许可证状态：PDF 由原发布者提供，仓库不再分发副本。
