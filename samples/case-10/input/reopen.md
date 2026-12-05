# Native save, close, reopen and re-export

Commands below use the installed EDA executable by basename, with working directory input/. Only authoring sessions were closed. All exports were produced by the editor API. No project source or exported netlist was hand-edited.

```text
lceda-pro session close --session fcfe49b1-3d0b-4b13-ae87-f25815cbbd7c --destroy
lceda-pro open --path divider-console.eprj3 --headless true
# returned session: d92d4493-ee6b-4f14-bd5a-9cf2b8f8bc6e
lceda-pro invoke --session d92d4493-ee6b-4f14-bd5a-9cf2b8f8bc6e --ext-uuid eda --code "/* activate page, export native netlist, run native DRC */"
lceda-pro session close --session d92d4493-ee6b-4f14-bd5a-9cf2b8f8bc6e --destroy
lceda-pro open --path divider-console.eprj3 --headless true
# final verification session: 1979829a-e86c-46a1-b1f3-868314294aa8
```

The invoke line above is an abbreviated command description, not a replayable exporter. The actual API operations were: dmt_Project.waitForReady; dmt_Schematic.getAllSchematicPagesInfo; openDocument; activateDocument; waitForDocumentReady; sch_Document.waitForAllDocsConsistent; sch_Drc.check(true,false,true); sch_ManufactureData.getNetlistFile(caseId,'JLCEDA'); sys_FileSystem.saveFileToFileSystem; sch_Document.save. PCB cases also used pcb_Net.getNetlist('JLCEDA') and pcb_Drc.checkDetailed({includeGroups:true}).

Final pages: P1. Final export UTC: 2026-12-04T09:19:00.829Z. Final session was closed after export.

| Native export | SHA-256 |
|---|---|
| baseline.schematic.netlist.json | f2ad7dde7da932d66e3e4ba59ab86c43f84545d13322f44356c350514956c3e9 |
| reopened.schematic.netlist.json | f2ad7dde7da932d66e3e4ba59ab86c43f84545d13322f44356c350514956c3e9 |
| final.schematic.netlist.json | f2ad7dde7da932d66e3e4ba59ab86c43f84545d13322f44356c350514956c3e9 |
| baseline.pcb.netlist.json | 03ce260042ab97ee31149b2df01bee0a60d994c79a002d31edd778954e524914 |
| reopened.pcb.netlist.json | 03ce260042ab97ee31149b2df01bee0a60d994c79a002d31edd778954e524914 |
| final.pcb.netlist.json | 03ce260042ab97ee31149b2df01bee0a60d994c79a002d31edd778954e524914 |

Final schematic change: [].

Final schematic versus PCB change: [].

Full component properties remain identical between baseline and final schematic exports. Only the declared one-point change is present. PCB copper evidence and original diagnostic text are preserved without adapting to detector output.
