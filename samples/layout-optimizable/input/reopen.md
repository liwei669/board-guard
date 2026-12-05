# Native layout reopen

The completed native project directory was relocated without editing its internal contents, then opened from the delivery root.

```text
lceda-pro open --path exhibit-dimmer.eprj3 --headless true
# returned session 004fc19e-fcf6-483c-97e4-60ab3befb701
lceda-pro session close --session 004fc19e-fcf6-483c-97e4-60ab3befb701 --destroy
```

Working directory for these commands: parent of input/. Native export API sequence: activate schematic; sch_ManufactureData.getNetlistFile; sch_Drc.check; activate PCB; pcb_Net.getNetlist; pcb_Drc.checkDetailed; save. Page P1; 49 components; export UTC 2026-12-04T09:14:36.460Z.

| Native export | SHA-256 |
|---|---|
| baseline.schematic.netlist.json | c51de5df25fe78f63361b78b5adfc673de89eba82ee304a7a15d536278983adc |
| reopened.schematic.netlist.json | e8b49d4aa4ba7e57653f70e174e773127d5ef61d310371506c3a53fc6afc0cf8 |
| reopened.pcb.netlist.json | 44e73f12417d8d962e12aa10b0e8dfec78eb99c6e7143c6ffcb517b01b0ec8b0 |

Exactly zero schematic/PCB pin-net differences. Native counts: 0 tracks, 0 vias, 0 pours. Native PCB DRC: 157 No Connection items, preserved in full.
