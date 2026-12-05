# BoardGuard

Pre-fabrication circuit investigation and bounded repair for real JLCEDA Pro projects. Native connections, documented device limits and declared operating conditions support each check. Missing evidence remains unresolved.

[中文](README.md) · [Deployment, integration and sample verification](docs/deployment.md) · [Install](INSTALL.md) · [Public-content policy](docs/privacy.md)

## Requirements and quick verification

Node.js 22+ with no runtime dependencies. Live engineering checks additionally require JLCEDA Pro on Windows; version 4.1.126 has been tested. Offline fixtures need neither EDA nor model credentials.

```powershell
node scripts/agent-bridge.mjs info
node scripts/replay-demo.mjs
node scripts/verify-demo.mjs
node scripts/check-detection.mjs
node scripts/run-regressions.mjs
node scripts/privacy-check.mjs
```

The v0.4.0 public distribution omits vendor PDFs: 254 regression tests pass, one explicitly skips archived-PDF verification, and none fail. Location checks pass 7/7. These are known regression fixtures, not accuracy measurements on unseen boards.

## Real projects

Keep the `.eprj3`, `sch/`, `pcb/` and other project folders together.

```powershell
node scripts/diagnose.mjs 'C:\Boards\controller\controller.eprj3' --config 'C:\Boards\controller.config.json'
```

The tool copies the complete project, opens the copy, runs native checks and verifies that the original digest did not change. Read `diagnosis.md`, `diagnosis.json` and `config-draft.json`. Exit codes are 0 for supported scope passing, 1 for execution failure, 2 for issues, and 3 for missing evidence or incomplete checks. A configuration draft is not a verified voltage declaration.

The public intercom demonstration has 46 components and 34 nets. The current diagnosis reports no confirmed constraint violations, no rule risks and 19 unresolved items; schematic/PCB DRC and connectivity checks are clean. Unresolved items are evidence gaps, not confirmed hardware faults.

## Agent integration

```powershell
node scripts/mcp-server.mjs
```

Configure a local stdio MCP server using absolute paths to Node and this script. Nine read-only tools expose inventory, native review and investigation sessions. There is no MCP apply tool. The deployment guide includes generated configuration, Codex TOML and actual-call acceptance steps.

For shell-capable hosts, use the JSON bridge:

```powershell
node scripts/agent-bridge.mjs info
node scripts/agent-bridge.mjs check-case case-01
```

`PASSED` means expected diagnostic findings matched, not that a deliberately faulty board is correct. MCP protocol compatibility does not establish a successful test on every host.

## Bounded repair and limitations

`agent-run` produces a plan by default. Explicit `--apply <plan>` modifies a copy only after verifying plan, source, configuration, profiles and runtime digests. Each step saves, reopens and checks six gates; failed checks roll back. The PCB is not synchronized automatically. Two proposal families are implemented: pull-up supply changes and I²C address conflicts.

Models may choose read-only investigation tools, but cannot supply trusted thresholds or fabricate verified findings. Selecting `--provider` transmits connection summaries and tool results to that endpoint. Current live model-investigation, unseen holdout, second-machine and successful two-step repair evidence remain incomplete.

Public files are limited to product code, deployment guidance, reviewed demonstration projects and redacted validation evidence. Original account ownership metadata, machine paths, private drafts, routing details and raw model exchanges are excluded. Evidence manifests explicitly record privacy-derived copies; electrical connections are preserved. Vendor PDFs are not redistributed.

See [validation](docs/validation.md), [investigation semantics](docs/autonomous-diagnosis.md), [privacy policy](docs/privacy.md) and [datasheet sources](docs/datasheets/README.md). Code license: [Apache-2.0](LICENSE). Zero findings is not whole-board correctness or safety certification.
