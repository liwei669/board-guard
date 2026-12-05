# Native save, close, reopen and re-export

Commands below use the installed EDA executable by basename, with working directory input/. Only authoring sessions were closed. All exports were produced by the editor API. No project source or exported netlist was hand-edited.

```text
lceda-pro session close --session 9b9ebf32-16bd-4b9e-8d68-cdeec78b7efc --destroy
lceda-pro open --path thermal-console.eprj3 --headless true
# returned session: ccc9520e-a517-49b1-89ad-b0f230e51fe4
lceda-pro invoke --session ccc9520e-a517-49b1-89ad-b0f230e51fe4 --ext-uuid eda --code "/* activate page, export native netlist, run native DRC */"
lceda-pro session close --session ccc9520e-a517-49b1-89ad-b0f230e51fe4 --destroy
lceda-pro open --path thermal-console.eprj3 --headless true
# final verification session: ccc5e04a-5cb9-476a-9dca-c8381146d429
```

The invoke line above is an abbreviated command description, not a replayable exporter. The actual API operations were: dmt_Project.waitForReady; dmt_Schematic.getAllSchematicPagesInfo; openDocument; activateDocument; waitForDocumentReady; sch_Document.waitForAllDocsConsistent; sch_Drc.check(true,false,true); sch_ManufactureData.getNetlistFile(caseId,'JLCEDA'); sys_FileSystem.saveFileToFileSystem; sch_Document.save. PCB cases also used pcb_Net.getNetlist('JLCEDA') and pcb_Drc.checkDetailed({includeGroups:true}).

Final pages: P1. Final export UTC: 2026-12-04T09:17:37.149Z. Final session was closed after export.

| Native export | SHA-256 |
|---|---|
| baseline.schematic.netlist.json | cf69e6bfee49710adcbaa7943bc3778001640d76783e4518d2b122211f0bdb46 |
| reopened.schematic.netlist.json | b95724babce037f39c6c5cd2ee579ed7c8fdcc2a6c35dd0b1b6e749b03d0e0ae |
| final.schematic.netlist.json | b95724babce037f39c6c5cd2ee579ed7c8fdcc2a6c35dd0b1b6e749b03d0e0ae |

Final schematic change: [{"ref":"IC711","pin":"4","before":"LOGIC_3V3","after":"VSS"}].

Final schematic versus PCB change: [].

Full component properties remain identical between baseline and final schematic exports. Only the declared one-point change is present. PCB copper evidence and original diagnostic text are preserved without adapting to detector output.
