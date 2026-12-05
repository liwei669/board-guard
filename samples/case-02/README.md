# case-02：复位/使能脚缺少上拉且悬空

输入取自真实修复后网表 `docs/demo/after.netlist.json`，字节未改动。
其中 U1（ESP32-C3-MINI-1）第 8 脚 EN 的网络为空；这是从既有片段选择的第二个检查目标，
不是第二次实机生成、投板或修复演示。

手册 v2.2 第 11 页表 3-1 要求 EN 不得悬空。
本案例期望 `ENABLE_FLOATING`，具体字段与来源在 `tests/expected/case-02.json`。
有合法主动驱动的 EN 不应仅因“没有上拉电阻”而报错，本例只描述明确悬空的片段。

```bash
node scripts/check-case.mjs case-02
```

**当前已通过**：`ENABLE_FLOATING` 规则只对 profile 声明的“不得悬空”引脚生效，且仅在该引脚网络为空时报出。
上述命令退出 0 并命中 U1.EN（脚 8），判定标准仍是“无缺失、无多余、无未决证据”。
本例的 `config.json` 用 `rules` 同时声明上拉过压与使能悬空两条规则，R1 接 3V3 不构成过压。
没有为本例生成新 `.eprj3`、修复补丁、截图或实机结果。
