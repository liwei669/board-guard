import { readFileSync } from 'node:fs';
import { auditNetlist } from '../src/audit.mjs';

const [netlistPath, configPath] = process.argv.slice(2);
if (!netlistPath || !configPath) { console.error('usage: node audit-netlist.mjs <netlist.json> <config.json>'); process.exit(1); }
const netlist = JSON.parse(readFileSync(netlistPath, 'utf8').replace(/^\uFEFF/, ''));
const config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
const report = auditNetlist(netlist, config);
console.log(JSON.stringify({
  status: report.status,
  findings: report.findings.map(f => ({ rule: f.rule, at: `${f.component}.${f.pinName || f.pin}`, net: f.net,
    voltage: f.voltage, limit: f.limit, margin: f.margin, method: f.method, message: f.message })),
  unverified: report.unverified,
  coverage: {
    components: report.coverage.components, reviewed: report.coverage.reviewedComponents,
    modelled: report.coverage.modelledComponents, familyOnly: report.coverage.familyOnlyComponents.length,
    pullups: report.coverage.checkedPullups, enable: report.coverage.checkedEnablePins,
    i2c: report.coverage.checkedI2cTargets, interfaces: report.coverage.checkedInterfacePins,
    inputHigh: report.coverage.checkedInputHighPins,
  },
}, null, 2));

