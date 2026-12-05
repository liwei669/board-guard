# Native save, close, reopen and re-export

Commands below use the installed EDA executable by basename, with working directory input/. Only authoring sessions were closed. All exports were produced by the editor API. No project source or exported netlist was hand-edited.

```text
lceda-pro session close --session a5e1dfa1-28e4-4646-9a32-a75acab76f99 --destroy
lceda-pro open --path supply-console.eprj3 --headless true
# returned session: baaad5b9-cba8-4ba5-90f1-c9872bfc3d8d
lceda-pro invoke --session baaad5b9-cba8-4ba5-90f1-c9872bfc3d8d --ext-uuid eda --code "/* activate page, export native netlist, run native DRC */"
lceda-pro session close --session baaad5b9-cba8-4ba5-90f1-c9872bfc3d8d --destroy
lceda-pro open --path supply-console.eprj3 --headless true
# final verification session: 68e84ee6-763a-4655-9d04-ae76ebc9f5d7
```

The invoke line above is an abbreviated command description, not a replayable exporter. The actual API operations were: dmt_Project.waitForReady; dmt_Schematic.getAllSchematicPagesInfo; openDocument; activateDocument; waitForDocumentReady; sch_Document.waitForAllDocsConsistent; sch_Drc.check(true,false,true); sch_ManufactureData.getNetlistFile(caseId,'JLCEDA'); sys_FileSystem.saveFileToFileSystem; sch_Document.save. PCB cases also used pcb_Net.getNetlist('JLCEDA') and pcb_Drc.checkDetailed({includeGroups:true}).

Final pages: P1. Final export UTC: 2026-12-04T09:16:54.334Z. Final session was closed after export.

| Native export | SHA-256 |
|---|---|
| baseline.schematic.netlist.json | 7d9f4c232f907e0a8ee0970d3554fe93da92c922c6ff91c4ab8e03f4ed9ed201 |
| reopened.schematic.netlist.json | 9333788c70534ad1e27fda19c0d1720577f2a4f0123c11f7f463cd89f473fe7c |
| final.schematic.netlist.json | 9333788c70534ad1e27fda19c0d1720577f2a4f0123c11f7f463cd89f473fe7c |

Final schematic change: [{"ref":"R510","pin":"1","before":"LOGIC_3V3","after":"AUX_5V"}].

Final schematic versus PCB change: [].

Full component properties remain identical between baseline and final schematic exports. Only the declared one-point change is present. PCB copper evidence and original diagnostic text are preserved without adapting to detector output.
