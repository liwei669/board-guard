# case-01：I²C 上拉误接 5 V

`input.netlist.json` 与 `docs/demo/before.netlist.json` 字节一致，是之前真实 EDA 导出。
对应完整文件夹工程在 `docs/demo/before-project/`，不能只取单独 `.eprj3`。

```bash
node scripts/check-case.mjs case-01
```

预期检出 `PULLUP_RAIL_TOO_HIGH`：R1 → I2C_SDA → U1.IO4。
本案例在受控支路范围内应匹配预期并退出 0。
`tests/expected/case-01.json` 存预期；`provenance.json` 存来源摘要。
运行结果写入 `out/cases/case-01.result.json`，不改写输入。
