# case-07: thermal-console

Two enclosure temperature channels sharing a 3.3 V I2C bus.

This is an independently authored native JLCEDA Pro 4.1.123.e61f456f project, deliberately changed through editor APIs. It is not a claimed field failure or a third-party design. The construction and deliberate change are disclosed as synthesised material; the native project and exported netlists are real, unmodified editor outputs.

Each address strap is a valid documented connection in isolation; the collision appears only when the two straps and the shared bus are considered together. The two sensors cannot be selected independently by the intended two addresses. Simultaneous responses can occur at 0x48; exact returned data is not asserted.

Open `input/thermal-console.eprj3` with its sibling `sch/` and `pcb/` directories. Select that project as the input; the other JSON files in input/ are archived evidence, not additional boards. The schematic has 19 components on one page, with native schematic DRC returning an empty array. This case intentionally has no PCB document; the sibling pcb/ directory is empty.

`expected.json` states only locations and observable connections. `input/connectivity-verification.json` compares the real exports without invoking BoardGuard. `input/reopen.md` records sessions and hashes. `input/format-validation.json` records the strict native format checker, including its unsupported folder-index result; it is not a detector report.
