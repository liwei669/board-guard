# 第三方样本来源与许可（provenance）

本文件记录**只在本地用于审查验证、不入库**的第三方工程：来源 URL、作者、许可、哈希。工程文件本身（`.eprj3` / `.epro2` / 其内部任何文件）**不提交到本仓库**；仓库里只保留本文件、电压声明配置与可复跑的命令。

审计口径：

- 许可结论以**作者发布页标注**为准，本仓库未逐页复核授权条款；若作者后续变更许可，以其页面为准。
- 哈希是"我实际审查的那份文件"的哈希，不是发布页的哈希：原始文件是复用模块导出（`.epro2`），实际审查用的是第三方把复用模块落盘为工程后的本地 `.eprj3` 副本，**转换链路是否为无损映射尚未验证**；`eprj3-intro.md` 是嘉立创EDA自动写入的格式说明，不是作者文档。
- 因此本文件的 sha256 只用于"同一份文件是否被换过"的比对，不构成对原工程内容真实性的背书。
- 工程目录的"清单 sha256" = 对 `sha256␠␠相对路径` 按路径排序后拼接再取 sha256，用来一次性锁定整份目录。

## 1. CH224K PD 多快充协议诱骗模块

| 项 | 值 |
| --- | --- |
| 发布页 | https://u.lceda.cn/catkindreamer/ch224k |
| 作者 | catkindreamer |
| 许可（发布页标注） | GPL-3.0 |
| 原始导出（本地，未入库） | `samples/lswjj/ReuseBlock_1_2026-12-04.epro2`，137 722 字节 |
| 原始导出 sha256 | `aada18987d2075f1b77f46f279f4b8edad400b30c783cdeea9f3de38d7ff1d02` |
| 实际审查的工程（本地副本） | `LCEDA-Pro/projects/boardguard-import/CH224K PD 多快充协议诱骗模块/`，5 个文件，1 088 665 字节 |
| 工程清单 sha256 | `e8c94af9761aaf81f59834c8f8321ce82afcc029438e0d29851796d87b9f0d28` |
| 审查报告（不入库） | `out/p2-normal-boards/reports/ch224k/CH224K PD 多快充协议诱骗模块.review.json` |

| 文件 | 字节 | sha256 |
| --- | --- | --- |
| `CH224K PD 多快充协议诱骗模块.eprj3` | 2676 | `f1eecf030163fc2aef7f6ad9759e5a1dd2c480f6cad80aab4c4e2bdb2a26b454` |
| `eprj3-intro.md` | 5831 | `562c143f175d6d8f86f9566f28444a5154caa9d4c01ee4d57eea092910486c5f` |
| `pcb/PCB1.epcb2` | 549395 | `4459cc244b0c4b2c40613de978d711cf69dd57afb879991ff6f5e0e257dd9bb8` |
| `sch/Schematic1/P1.esch2` | 530323 | `ce8d3985935808a31f21218ea384e9933d0ca8e720fc67a477dbe0f09ab86b56` |
| `sch/Schematic1/Schematic1.ecfg` | 440 | `c83cd08119eddcbdb616172b43e03fb26eb0281f6c07fc50814164b3a73c9f65` |

## 2. 【电赛模块3】50V转5V&3.3V MP4573MP20051

| 项 | 值 |
| --- | --- |
| 发布页 | https://lceda.cn/mps-core-source-square/mp4573-mp20051 |
| 作者 | mps-core-source-square（MPS 官方开源广场） |
| 许可（发布页标注） | GPL-3.0 |
| 原始导出（本地，未入库） | `samples/lswjj/ReuseBlock_2_2026-12-04.epro2`，141 739 字节 |
| 原始导出 sha256 | `a208ab8eb336be13a6d9addc92173593634443c7246897e495e2d30b47160c08` |
| 实际审查的工程（本地副本） | `LCEDA-Pro/projects/boardguard-import/【电赛模块3】50V转5V&3.3V MP4573MP20051/`，5 个文件，1 875 937 字节 |
| 工程清单 sha256 | `d15158356d4bd99efee720efadddbb4e66ebd6ac278d48c054bb7d3cdfa0af3e` |
| 审查报告（不入库） | `out/p2-normal-boards/reports/mps/【电赛模块3】50V转5V&3.3V MP4573MP20051.review.json` |

| 文件 | 字节 | sha256 |
| --- | --- | --- |
| `【电赛模块3】50V转5V&3.3V MP4573MP20051.eprj3` | 2755 | `deb9986d7c5158dfcaba674d4246873d89630418260a849800d9b8d6db735718` |
| `eprj3-intro.md` | 5831 | `562c143f175d6d8f86f9566f28444a5154caa9d4c01ee4d57eea092910486c5f` |
| `pcb/MP4573+MP20051DQ.epcb2` | 1148382 | `8f9f3defb1b138cc73c3f897fa3ec44e299ea93bc9eca0437513ff85fad1b202` |
| `sch/MP4573+MP20051DQ/MP4573+MP20051DQ.ecfg` | 446 | `7fa3f2151cdb0758ec00412134121acb0c75d4d1888373ad8ffaaf5b35f9a29b` |
| `sch/MP4573+MP20051DQ/MP4573+MP20051DQ.esch2` | 718523 | `98afe879abf522c3a636d12905ad77ff44996c9bcb1015c65fe82dde8104c3ca` |

> 备注：这份 `.eprj3` 在本轮审查期间被第三方重新落盘过一次（`.esch2` 从 718 034 字节变成 718 523 字节）。用新旧两版导出的网表 SHA-256 相同（`185b67a0105f4e82cd7452753f25b677bda1b6090fb9e850c5e716fa85201fb9`），所以审查结论不受这次重写影响；上表是最终被审查的那一版。

## 3. 智能家居系统

| 项 | 值 |
| --- | --- |
| 发布页 | https://u.lceda.cn/hanzizuiniu/smart-home-system |
| 作者 | hanzizuiniu |
| 许可（发布页标注） | GPL-3.0 |
| 原始导出（本地，未入库） | `samples/lswjj/ReuseBlock_3_2026-12-04.epro2`，148 619 字节 |
| 原始导出 sha256 | `ee1fbbe58ed1459b1715456b903678458ac57483bb391c59895cfb5f21d27e35` |
| 实际审查的工程（本地副本） | `LCEDA-Pro/projects/boardguard-import/智能家居系统/`，5 个文件，2 197 798 字节 |
| 工程清单 sha256 | `b9225779b47e955e1373f1a8ff1c37d87151c86997a42ad8749e7c676a2f8e34` |
| 审查报告（不入库） | `out/p2-normal-boards/reports/smart-home/智能家居系统.review.json` |

| 文件 | 字节 | sha256 |
| --- | --- | --- |
| `智能家居系统.eprj3` | 2691 | `b0b50d29dcf1d0d8c633fbdece924e97d748e7662d5a3f3c2348659a66f6279e` |
| `eprj3-intro.md` | 5831 | `562c143f175d6d8f86f9566f28444a5154caa9d4c01ee4d57eea092910486c5f` |
| `pcb/智能家居面板PCB.epcb2` | 1078133 | `9fe06db51dbd642fca7478f3b5fcb405c6764377e1aff136f3e9b04ddf1d01d7` |
| `sch/智能家居面板原理图/P1.esch2` | 1110686 | `283d89d8cd6a57bfaeb91282e1e985e449f41a568b25a8d19e0b7f885cf7bbb5` |
| `sch/智能家居面板原理图/智能家居面板原理图.ecfg` | 457 | `1bdb22c56dc65fdfee14501b8df1f621fffe1e1f8090cad3f3e11ecb9af6ec1e` |

## 与仓库的关系

- 这三份工程**不入库**：`samples/lswjj/` 保持未跟踪，`out/` 被 `.gitignore` 覆盖（报告与哈希清单都在 `out/`）。
- 仓库里只提交：本文件、`configs/samples/*.config.json`（电压声明依据写在 `conditions` 里）与复跑命令。
- 审查结论只是**本地一次性实测**，没有把这三块板做成回归门；要变成回归门，先得解决许可与体积问题（GPL 工程文件入库会给下游带来同等许可义务）。