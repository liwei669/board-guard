import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { auditNetlist } from '../src/audit.mjs';

const [input, configPath = 'configs/demo.config.json', output] = process.argv.slice(2);
if (!input) {
  console.error('Usage: node scripts/audit.mjs <JLCEDA-netlist.json> [rail-config.json] [report.json]');
  process.exitCode = 1;
} else {
  try {
    const result = auditNetlist(readFileSync(input, 'utf8'), JSON.parse(readFileSync(configPath, 'utf8')));
    const text = JSON.stringify(result, null, 2);
    if (output) { mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, text); }
    console.log(text);
    process.exitCode = result.findings.length ? 2 : result.unverified.length ? 3 : 0;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
