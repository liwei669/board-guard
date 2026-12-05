# case-05: supply-console

Contact input console with an externally regulated 3.3 V logic input and 5 V auxiliary input.

This is an independently authored native JLCEDA Pro 4.1.123.e61f456f project, deliberately changed through editor APIs. It is not a claimed field failure or a third-party design. The construction and deliberate change are disclosed as synthesised material; the native project and exported netlists are real, unmodified editor outputs.

The resistor and MCU use short labelled stubs in different drawing areas; all stubs remain connected and their labels name the actual rails. With the external contact open, CONTACT_IN is pulled toward 5 V through 4.7 kohm. This may inject current into the 3.3 V input protection; the actual pad voltage/current has not been measured.

Open `input/supply-console.eprj3` with its sibling `sch/` and `pcb/` directories. Select that project as the input; the other JSON files in input/ are archived evidence, not additional boards. The schematic has 17 components on one page, with native schematic DRC returning an empty array. This case intentionally has no PCB document; the sibling pcb/ directory is empty.

`expected.json` states only locations and observable connections. `input/connectivity-verification.json` compares the real exports without invoking BoardGuard. `input/reopen.md` records sessions and hashes. `input/format-validation.json` records the strict native format checker, including its unsupported folder-index result; it is not a detector report.
