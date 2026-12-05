# Native save, close, reopen and re-export

Commands below use the installed EDA executable by basename, with working directory input/. Only authoring sessions were closed. All exports were produced by the editor API. No project source or exported netlist was hand-edited.

```text
lceda-pro session close --session 16b6d3c9-2b5b-4cf8-bd8f-bb7ff9702d4d --destroy
lceda-pro open --path remote-console.eprj3 --headless true
# returned session: 40a5391e-ed10-4237-bdf4-478f223fe626
lceda-pro invoke --session 40a5391e-ed10-4237-bdf4-478f223fe626 --ext-uuid eda --code "/* activate page, export native netlist, run native DRC */"
lceda-pro session close --session 40a5391e-ed10-4237-bdf4-478f223fe626 --destroy
lceda-pro open --path remote-console.eprj3 --headless true
# final verification session: f08c9b84-3f36-4b94-841c-1244dc2f9286
```

The invoke line above is an abbreviated command description, not a replayable exporter. The actual API operations were: dmt_Project.waitForReady; dmt_Schematic.getAllSchematicPagesInfo; openDocument; activateDocument; waitForDocumentReady; sch_Document.waitForAllDocsConsistent; sch_Drc.check(true,false,true); sch_ManufactureData.getNetlistFile(caseId,'JLCEDA'); sys_FileSystem.saveFileToFileSystem; sch_Document.save. PCB cases also used pcb_Net.getNetlist('JLCEDA') and pcb_Drc.checkDetailed({includeGroups:true}).

Final pages: P1. Final export UTC: 2026-12-04T09:17:15.577Z. Final session was closed after export.

| Native export | SHA-256 |
|---|---|
| baseline.schematic.netlist.json | 894143ca87df1d05c13de5990a835e45c58bb69df7bc9c7d68b4d348131bb81c |
| reopened.schematic.netlist.json | 9753a485b8402a7e888bea6cb6b6b679dba415227398dd0e152a04c3defb9efd |
| final.schematic.netlist.json | 9753a485b8402a7e888bea6cb6b6b679dba415227398dd0e152a04c3defb9efd |

Final schematic change: [{"ref":"IC610","pin":"2","before":"LINK_CONTROL","after":"LOGIC_3V3"}].

Final schematic versus PCB change: [].

Full component properties remain identical between baseline and final schematic exports. Only the declared one-point change is present. PCB copper evidence and original diagnostic text are preserved without adapting to detector output.
