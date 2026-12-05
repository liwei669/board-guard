# case-03：I²C 地址冲突

这是**人工编写的最小网表样例**，不是 EDA 导出，不声称存在已验证的可编辑工程或实板。
它只描述两个 TMP102 在同一 SDA/SCL 总线段、同时供电、没有总线复用/地址转换/隔离的情形。

根据 TI TMP102 手册 SBOS397I（2024-06）：

- 第 3 页表 4-1：SCL=1、GND=2、ALERT=3、ADD0=4、V+=5、SDA=6。
- 第 11 页表 6-4：ADD0 接 GND 时，7 位地址为 `1001000`，即 `0x48`。

输入中 U2、U3 的 ADD0 均接 GND，SDA/SCL 网络相同，因此规范期望
`I2C_ADDRESS_CONFLICT`，定位两个器件及冲突地址。
来源和假设在 `provenance.json`，预期在 `tests/expected/case-03.json`。
样例省略控制器与总线上拉等完整工作电路要求，不用于全板正确性检查。

```bash
node scripts/check-case.mjs case-03
```

**当前已通过**：`I2C_ADDRESS_CONFLICT` 按 ADD0 所连网络解析地址（GND 0x48 / V+ 0x49 / SDA 0x4A / SCL 0x4B），
命令退出 0，定位 U2、U3 同为 `0x48`；把其中一个 ADD0 改接 V+ 后规则不再报冲突。
ADD0 接未声明网络时返回待确认，不猜地址。未执行工程修复或物理测试。
