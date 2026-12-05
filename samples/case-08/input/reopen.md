# Native save, close, reopen and re-export

Commands below use the installed EDA executable by basename, with working directory input/. Only authoring sessions were closed. All exports were produced by the editor API. No project source or exported netlist was hand-edited.

```text
lceda-pro session close --session 34f59665-1ecb-46b7-88d4-96c4cbd1d65c --destroy
lceda-pro open --path pixel-console.eprj3 --headless true
# returned session: 4a3305c4-a109-44eb-b30b-5ea0d882903d
lceda-pro invoke --session 4a3305c4-a109-44eb-b30b-5ea0d882903d --ext-uuid eda --code "/* activate page, export native netlist, run native DRC */"
lceda-pro session close --session 4a3305c4-a109-44eb-b30b-5ea0d882903d --destroy
lceda-pro open --path pixel-console.eprj3 --headless true
# final verification session: b62b57a0-cdf5-4908-85f5-a1d4fc5f3fb0
```

The invoke line above is an abbreviated command description, not a replayable exporter. The actual API operations were: dmt_Project.waitForReady; dmt_Schematic.getAllSchematicPagesInfo; openDocument; activateDocument; waitForDocumentReady; sch_Document.waitForAllDocsConsistent; sch_Drc.check(true,false,true); sch_ManufactureData.getNetlistFile(caseId,'JLCEDA'); sys_FileSystem.saveFileToFileSystem; sch_Document.save. PCB cases also used pcb_Net.getNetlist('JLCEDA') and pcb_Drc.checkDetailed({includeGroups:true}).

Final pages: P1. Final export UTC: 2026-12-04T09:17:59.152Z. Final session was closed after export.

| Native export | SHA-256 |
|---|---|
| baseline.schematic.netlist.json | 6095cd667ea1f83b1db298af7b8b90ec2fe3be305ce15d0a4fca8d55740058b2 |
| reopened.schematic.netlist.json | 960c5b3b93d27783c771bc5328e9d46b176cf86eaaba6732f4849b28f5512832 |
| final.schematic.netlist.json | 960c5b3b93d27783c771bc5328e9d46b176cf86eaaba6732f4849b28f5512832 |

Final schematic change: [{"ref":"IC810","pin":"5","before":"LOGIC_3V3","after":"VSS"}].

Final schematic versus PCB change: [].

Full component properties remain identical between baseline and final schematic exports. Only the declared one-point change is present. PCB copper evidence and original diagnostic text are preserved without adapting to detector output.
