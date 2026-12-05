# P2 三块真实板卡的主控/电源手册归档

本文档记录 P2（真实 GPL-3.0 工程）里三块板卡上**尚未建模**的六类主控/电源器件的
手册来源、取回方式与校验值。归档目的是给这些器件建电气 profile 提供可复核证据，
不改变 `profiles/parts.json` 现有的任何条目。

取回时间：2026-12-04（Asia/Shanghai）。所有文件均按 `%PDF-` 魔数、页数与正文标题
逐份核对过（PyMuPDF 抽取正文，不是自动批量下载后未验证）。

## 清单

| 板卡 | 位号 | 器件（板上写法） | 归档文件 | 页数 | 字节 | SHA-256 |
| --- | --- | --- | --- | --- | --- | --- |
| CH224K PD 多快充协议诱骗模块 | U2 | `CH224K` | `CH224K-datasheet-wch-lcsc.pdf` | 16 | 353 846 | `df4f8a9f305df715b1c3617e89505faaa2223a0e4053b44373c5deb565b63c0d` |
| 【电赛模块3】50V转5V&3.3V MP4573MP20051 | U1 | `MPQ4576` | `MPQ4576-datasheet-mps.pdf` | 34 | 2 972 333 | `e57d42b7263080171be4cbbb72c4cbe6bbdedbd44ed6bb70c23f69e96ee4e024` |
| 【电赛模块3】50V转5V&3.3V MP4573MP20051 | U2 | `MP20051DQ-LF-Z` | `MP20051DQ-LF-Z-datasheet-ickey.pdf` | 13 | 350 156 | `e6ab045226d7900ebd26a352a386d11a10a7acb8b45427c1293c844188f12932` |
| 智能家居系统 | U4 | `esp32-wrover-IE-N8R8`（ESP32-WROVER-IE） | `ESP32-WROVER-E-IE-datasheet-ickey.pdf` | 29 | 765 277 | `774ae40d06bd35c49ee0d49a41e52c15e305838145a468a3a5224c9c23be3dbe` |
| 智能家居系统 | U4 | 同上（中文最新版） | `ESP32-WROVER-E-IE-datasheet-v2.4-cn-espressif.pdf` | 53 | 1 849 487 | `2542f05cea05da2b81320b130728799b955ffe1bd4216b4c3e4c3939cf87313c` |
| 智能家居系统 | U2 | `SPX3819M5-L-3-3/TR` | `SPX3819M5-L-3-3-datasheet-ickey.pdf` | 13 | 1 217 248 | `43b63129331150a20339623920ea9f7be758d93e700a3459beb190d483ad35a2` |
| 智能家居系统 | U1 | `LM2596S-5.0`（C347421） | `LM2596-datasheet-ti-snvs124.pdf` | 47 | 5 095 029 | `2eec90879908cf711b84d4f0c5d534c3cd12c576d25254b7019247435af4ab0f` |

位号与型号取自各工程导出的网表（`out/lswjj-review/dump-*/*-sch-0.enet`），不是照抄
板名或商品标题。

## 每份手册的来源与核对结果

### CH224K → `CH224K-datasheet-wch-lcsc.pdf`

- 头版正文：`CH224 手册` `https://wch.cn` `V2.1`，16 页，中文。
- 来源：立创商城商品页 CH224K（C970725）的「数据手册」按钮直链
  `https://datasheet.lcsc.com/datasheet/pdf/4f12eebccb4eda2c0038806df0155265.pdf?productCode=C970725`。
  该副本即 WCH 原版《CH224 手册》，非第三方重排。
- 取回方式：`Invoke-WebRequest` 直接下载（无登录、无签名参数）。
- 已核对正文出现 `VBUS`、`VDD`、`CH224K 引脚功能说明` 等章节。

### MPQ4576 → `MPQ4576-datasheet-mps.pdf`

- 头版正文：`MPQ4576 600mA, 60V, High-Efficiency, Fully Integrated Synchronous Buck
  Converter, AEC-Q100 Qualified` `MPQ4576 Rev. 1.0` `6/3/2021`，34 页。
- 来源：Mouser 数据手册镜像
  `https://www.mouser.cn/datasheet/2/277/MPQ4576GQBE_AEC1-2946650.pdf`（MPS 原版文档）。
- 为何不直接用嘉立创：立创/JLC 该型号页面给出的是**带 OSS 签名**的临时地址
  （`jlc-prod-smt.oss-eu-central-1.aliyuncs.com/smtDataManualFile/...`）和
  `wmsc.lcsc.com/wmsc/upload/file/pdf/v2/lcsc/...`，脚本直连分别返回 403
  （签名态）与 142 字节拦截页；立创商品页自身没有像 CH224K 那样暴露公开 PDF 直链。
- 已核对正文出现 `ABSOLUTE MAXIMUM RATINGS`、`PIN CONFIGURATION`、`EN`、`FB` 等章节。

### MP20051 → `MP20051DQ-LF-Z-datasheet-ickey.pdf`

- 头版正文：`MP20051 Low Noise, High PSRR, 1A Linear Regulator` `MP20051 Rev.1.2`
  `3/17/2017`，13 页。
- 来源：云汉芯城（ICkey）检索 `MP20051DQ-LF-Z` 的商品行「数据手册」按钮，解析出的静态
  地址 `https://www.ickey.cn/static-pf/datasheet/17/79/9cb6/17/a1356bfbe6c829b9a1d5eede4ba19b26.pdf`。
- 取回方式：`fetch` 直连，`Content-Type: application/pdf`，无需登录态即可下载
  （检索与点按钮用的是 Playwright 会话，PDF 本身是公开静态文件）。
- 说明：早前拿到过 MPS 同系列 **MPQ20051-AEC1**（Rev.1.0, 2016）副本，但它对应的是
  AEC-Q100 型号；板上 U2 是 `MP20051DQ-LF-Z`（非 Q 版），所以改用这份 Rev.1.2 原版，
  避免用姊妹料手册冒充本料。

### ESP32-WROVER-IE → 两份

- `ESP32-WROVER-E-IE-datasheet-ickey.pdf`：头版 `ESP32-WROVER-E & ESP32-WROVER-IE
  Datasheet Version 1.5`（Espressif，2022，英文），29 页；来源为 ICkey 检索
  `ESP32-WROVER-E` 首行（N8R8）「数据手册」直链
  `https://www.ickey.cn/static-pf/datasheet/b2/0e/1b98/b20e1b986ee8489e82be4084114bb409.pdf`。
- `ESP32-WROVER-E-IE-datasheet-v2.4-cn-espressif.pdf`：头版 `ESP32-WROVER-E &
  ESP32-WROVER-IE 技术规格书 版本 2.4`，中文，53 页；来源为 Espressif 官网
  `https://www.espressif.com/sites/default/files/documentation/esp32-wrover-e_esp32-wrover-ie_datasheet_cn.pdf`。
- 两份都保留：v1.5 是云汉镜像的英文版（板上模组同系列），v2.4 是厂家当前最新中文版，
  建 profile 时以更新版本的「推荐工作条件 / 绝对最大额定值」为准，英文版用于交叉核对
  引脚名与 strapping 说明。
- 注意：文件名按板上实际模组写成 `-E-IE`（Espressif 一份手册同时覆盖 E 与 IE 两种天线
  形式），不是笔误。

### SPX3819 → `SPX3819M5-L-3-3-datasheet-ickey.pdf`

- 头版正文：`SPX3819 500mA Low-Noise LDO Voltage Regulator` `December 2019 Rev. 2.0.5`，
  13 页（MaxLinear 原版）。
- 来源：ICkey 检索 `SPX3819M5-L-3-3` 首行 `SPX3819M5-L-3-3/TR` 的「数据手册」直链
  `https://www.ickey.cn/static-pf/datasheet/2a/80/793f/2a80793f934ea89532387685d3a6b25b.pdf`。
- 与板上位号 U2 的 `Manufacturer Part` 完全一致；已核对正文有 `ABSOLUTE MAXIMUM
  RATINGS`、`PIN CONFIGURATION`、`EN`。

### LM2596 → `LM2596-datasheet-ti-snvs124.pdf`

- 头版正文：`LM2596 SIMPLE SWITCHER® Power Converter 150-kHz 3-A Step-Down Voltage
  Regulator`，47 页，文档号 `SNVS124`（TI 官方，2023-03 修订版）。
- 来源：`https://www.ti.com/lit/ds/symlink/lm2596.pdf`。
- 为何不用云汉的：ICkey 对 `LM2596S-5.0` 给出的「数据手册」是 **15 页纯图片扫描件**
  （PyMuPDF 逐页抽取正文全为空，`creationDate 2025-10-11`，2 007 434 字节），既无法
  核对文本也无法引用条款，故弃用并改为归档 TI 官方可检索文本版；云汉截图件已删除，
  不在仓库留半可靠副本。

## 与现有归档的关系

- 这六份手册**尚未**进入 `profiles/parts.json`。建成 profile 后，按本目录 `README.md`
  的约定补 `evidence.localCopy` 与 `evidence.pdfSha256`，并同步本文件与 `README.md` 的
  「有电气 profile 的手册」表。
- 本轮只归档、不改规则：`src/` 与 `configs/` 未改动，`node --test` 的 136 项结果不受影响。
- 哈希只用于防篡改与复核，不代表手册许可证变化：这些 PDF 由厂家公开发布，仓库保存的
  是评审证据副本。

## 复核方法

```powershell
# 逐份核对魔数 / 页数 / 头版标题 / 哈希（PyMuPDF 已随仓库文档流程安装）
python -c "import pymupdf; d=pymupdf.open('docs/datasheets/MP20051DQ-LF-Z-datasheet-ickey.pdf'); print(d.page_count, d[0].get_text()[:80])"
node -e "const c=require('node:crypto'),f=require('node:fs');for(const n of process.argv.slice(1)){const b=f.readFileSync(n);console.log(c.createHash('sha256').update(b).digest('hex'),b.length,n)}" docs/datasheets/*.pdf
```