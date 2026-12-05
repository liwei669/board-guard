# case-10: divider-console

Passive analogue divider and low-pass filter with local supply decoupling.

This is an independently authored native JLCEDA Pro 4.1.123.e61f456f project, deliberately changed through editor APIs. It is not a claimed field failure or a third-party design. The construction and deliberate change are disclosed as synthesised material; the native project and exported netlists are real, unmodified editor outputs.

The short supply spur terminates beside a 0603 decoupling pad; the small positive gap is hard to estimate at ordinary board zoom. The native PCB clearance check reports the two local copper objects. No board-wide clearance or connectivity failures were introduced.

Open `input/divider-console.eprj3` with its sibling `sch/` and `pcb/` directories. Select that project as the input; the other JSON files in input/ are archived evidence, not additional boards. The schematic has 5 components on one page, with native schematic DRC returning an empty array. The final native PCB report contains 1 items; see input/final.pcb.drc.json.

`expected.json` states only locations and observable connections. `input/connectivity-verification.json` compares the real exports without invoking BoardGuard. `input/reopen.md` records sessions and hashes. `input/format-validation.json` records the strict native format checker, including its unsupported folder-index result; it is not a detector report.
