# Six-zone exhibit lighting dimmer

This independently authored native project controls six low-voltage exhibit lighting channels using ESP32-C3 and AO3400A low-side switches. It is not based on a radio or water-monitoring board. Power is supplied externally at regulated 3.3 V and 5 V.

Open exhibit-dimmer.eprj3 with sibling sch/ and pcb/ directories. There are 49 components and 33 named connected nets on a 230 x 190 mm, two-layer board. All component pads are present. Components are arranged in scattered designator rows. Native enumeration after reopen confirms 0 copper tracks, 0 vias and 0 pours. The board outline is an outline-layer polygon, not copper. Schematic and PCB pin assignments agree exactly.

**Acceptance limitation:** native PCB DRC reports 157 No Connection items on this intentionally unrouted board. All other native groups are zero. The requested combination of no copper and total DRC 0 was not achieved. No connection checks were disabled and no zero result is claimed. Use this as a real unrouted placement candidate, not as a DRC-clean acceptance fixture. The native schematic DRC is empty.

Current lengths below are Euclidean minimum-spanning-tree estimates from native pad centers, not routed track lengths. The calculation and full geometry are in input/airwire-length-estimates.json and input/placement.json.

| Net | Current estimated length |
|---|---:|
| CHIP_EN | 270.2 mm |
| SINK_4 | 209.7 mm |
| LOGIC_3V3 | 208.8 mm |
| GATE_4 | 203.5 mm |
| GATE_5 | 203.5 mm |
| ZONE_3 | 143.4 mm |

Group each MOSFET, gate resistor, gate pull-down and output connector by channel. Move local supply capacitors beside their loads; keep the MCU reset RC and buttons close to the MCU; reserve its module antenna area. These placement changes should shorten the current long gate, reset and output connections. No layout optimizer was run, so actual improvement is unmeasured.

The native format checker cannot validate the folder-style .eprj3 index. Its strict PCB source check additionally reports five missing preference/display metadata fields in editor-generated records; details are preserved in input/format-validation.json. The real project nevertheless reopened and re-exported successfully. No internal source was patched to silence those diagnostics.
