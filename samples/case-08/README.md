# case-08: pixel-console

MCU controlled 5 V exhibit status pixel, with a dual-supply translator.

This is an independently authored native JLCEDA Pro 4.1.123.e61f456f project, deliberately changed through editor APIs. It is not a claimed field failure or a third-party design. The construction and deliberate change are disclosed as synthesised material; the native project and exported netlists are real, unmodified editor outputs.

Both translator supply rails and data destinations are plausible; the wrong direction is visible only after tracing A/B destinations and checking the DIR truth table. DIR low selects B-to-A translation while the intended pixel data path is A-to-B. The intended MCU-to-pixel stream is therefore not driven along that path.

Open `input/pixel-console.eprj3` with its sibling `sch/` and `pcb/` directories. Select that project as the input; the other JSON files in input/ are archived evidence, not additional boards. The schematic has 20 components on one page, with native schematic DRC returning an empty array. This case intentionally has no PCB document; the sibling pcb/ directory is empty.

`expected.json` states only locations and observable connections. `input/connectivity-verification.json` compares the real exports without invoking BoardGuard. `input/reopen.md` records sessions and hashes. `input/format-validation.json` records the strict native format checker, including its unsupported folder-index result; it is not a detector report.
