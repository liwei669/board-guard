# Native save, close, reopen and re-export

Commands below use the installed EDA executable by basename, with working directory input/. Only authoring sessions were closed. All exports were produced by the editor API. No project source or exported netlist was hand-edited.

```text
lceda-pro session close --session 002dd731-9120-48f7-8db0-2b37f2ad8206 --destroy
lceda-pro open --path filter-console.eprj3 --headless true
# returned session: b8b3517a-3e80-498d-9ee2-0179457fc56f
lceda-pro invoke --session b8b3517a-3e80-498d-9ee2-0179457fc56f --ext-uuid eda --code "/* activate page, export native netlist, run native DRC */"
lceda-pro session close --session b8b3517a-3e80-498d-9ee2-0179457fc56f --destroy
lceda-pro open --path filter-console.eprj3 --headless true
# final verification session: 4fbdd9fc-35a8-48b6-92e9-5c2a689d160f
```

The invoke line above is an abbreviated command description, not a replayable exporter. The actual API operations were: dmt_Project.waitForReady; dmt_Schematic.getAllSchematicPagesInfo; openDocument; activateDocument; waitForDocumentReady; sch_Document.waitForAllDocsConsistent; sch_Drc.check(true,false,true); sch_ManufactureData.getNetlistFile(caseId,'JLCEDA'); sys_FileSystem.saveFileToFileSystem; sch_Document.save. PCB cases also used pcb_Net.getNetlist('JLCEDA') and pcb_Drc.checkDetailed({includeGroups:true}).

Final pages: P1. Final export UTC: 2026-12-04T09:18:30.256Z. Final session was closed after export.

| Native export | SHA-256 |
|---|---|
| baseline.schematic.netlist.json | 994fce5928fbe98a55be3a78d3ef353c7870c4f5f3f7e928d0004af71ef91add |
| reopened.schematic.netlist.json | 994fce5928fbe98a55be3a78d3ef353c7870c4f5f3f7e928d0004af71ef91add |
| final.schematic.netlist.json | 994fce5928fbe98a55be3a78d3ef353c7870c4f5f3f7e928d0004af71ef91add |
| baseline.pcb.netlist.json | c915b7f0599ce67e1c5d80ad73164aede88301bc795f4e8942cca971a7053973 |
| reopened.pcb.netlist.json | 6c2ac2b96c892306a2cdbdcc9a1ae35ab184b9a497cdf0ec7b545b9ee8184b65 |
| final.pcb.netlist.json | 6c2ac2b96c892306a2cdbdcc9a1ae35ab184b9a497cdf0ec7b545b9ee8184b65 |

Final schematic change: [].

Final schematic versus PCB change: [{"ref":"C901","pin":"1","before":"FILTER_IN","after":"SUPPLY_5V"}].

Full component properties remain identical between baseline and final schematic exports. Only the declared one-point change is present. PCB copper evidence and original diagnostic text are preserved without adapting to detector output.
