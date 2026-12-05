# case-09: filter-console

Passive external contact input divider and low-pass filter.

This is an independently authored native JLCEDA Pro 4.1.123.e61f456f project, deliberately changed through editor APIs. It is not a claimed field failure or a third-party design. The construction and deliberate change are disclosed as synthesised material; the native project and exported netlists are real, unmodified editor outputs.

The copper geometry and component placement are unchanged. The incorrect pad assignment is under the capacitor body and is not apparent from the visible track route. The native editor reports one schematic/PCB assignment difference and four related PCB observations: one zero-clearance contact, two no-connection endpoints, and the netlist mismatch message.

Open `input/filter-console.eprj3` with its sibling `sch/` and `pcb/` directories. Select that project as the input; the other JSON files in input/ are archived evidence, not additional boards. The schematic has 5 components on one page, with native schematic DRC returning an empty array. The final native PCB report contains 4 items; see input/final.pcb.drc.json.

`expected.json` states only locations and observable connections. `input/connectivity-verification.json` compares the real exports without invoking BoardGuard. `input/reopen.md` records sessions and hashes. `input/format-validation.json` records the strict native format checker, including its unsupported folder-index result; it is not a detector report.
