# 符号引脚能力复核（2026-12-05）

ESP32-C3-MINI-1：乐鑫英文规格书 v2.2，第 11 页表 3-1，RXD0=30、TXD0=31，二者类型均为 I/O/T。2026-12-05 从厂家 URL 下载的 PDF SHA-256 为 `b53790a43866afb431ecc121d1b73d514aea1bf4934906f2eab630310528b1e0`，与既有证据索引一致。核对了表格渲染及真实工程导出的 pin name；修正 outputPins 中对调的名称。外设 UART 功能名不表示固件当前一定把该脚配置为输出。

来源：https://www.espressif.com/sites/default/files/documentation/esp32-c3-mini-1_datasheet_en.pdf

ESP32-WROVER-E/IE：乐鑫中文规格书 v2.4，印刷页 11（PDF 第 12 页）表 3，SENSOR_VP/GPIO36、SENSOR_VN/GPIO39、IO34、IO35 的类型为 I，其余列举的 GPIO 为 I/O。已逐行渲染复核。原生符号的编号与模组焊盘号不同，保留既有符号映射：符号 3/4/5/6 对应这四个仅输入 GPIO；只从 outputPins 移除，不从 inputPins 移除。该副本 SHA-256 为 `2542f05cea05da2b81320b130728799b955ffe1bd4216b4c3e4c3939cf87313c`。

来源：https://www.espressif.com/sites/default/files/documentation/esp32-wrover-e_esp32-wrover-ie_datasheet_cn.pdf

`tests/profile-semantics.test.mjs` 守住号名及仅输入能力，不用 PDF 哈希代替参数语义验证。参数更改须重新核对版本、页码和符号映射。未知器件没有自动生成可信 profile。
