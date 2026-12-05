# case-06: remote-console

Half duplex 3.3 V RS485 link controller with MCU service and power connectors.

This is an independently authored native JLCEDA Pro 4.1.123.e61f456f project, deliberately changed through editor APIs. It is not a claimed field failure or a third-party design. The construction and deliberate change are disclosed as synthesised material; the native project and exported netlists are real, unmodified editor outputs.

The receive-enable and transmit-enable wires look like ordinary labelled control stubs; identifying the effect requires following both stubs and checking their opposite active levels. The receiver is disabled while transmitter direction control remains available. Expected symptom: the MCU can command a transmission but cannot receive through the disabled receiver.

Open `input/remote-console.eprj3` with its sibling `sch/` and `pcb/` directories. Select that project as the input; the other JSON files in input/ are archived evidence, not additional boards. The schematic has 19 components on one page, with native schematic DRC returning an empty array. This case intentionally has no PCB document; the sibling pcb/ directory is empty.

`expected.json` states only locations and observable connections. `input/connectivity-verification.json` compares the real exports without invoking BoardGuard. `input/reopen.md` records sessions and hashes. `input/format-validation.json` records the strict native format checker, including its unsupported folder-index result; it is not a detector report.
