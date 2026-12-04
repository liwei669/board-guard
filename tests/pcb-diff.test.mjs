import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { diffNetlists } from '../src/pcb-diff.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const schematic = read('samples/case-01/input.netlist.json');

function parse() {
  return JSON.parse(schematic);
}

function component(parsed, designator) {
  return Object.values(parsed.components).find(item => item.props.Designator === designator);
}

test('identical schematic and PCB netlists pass', () => {
  const result = diffNetlists(schematic, schematic);
  assert.equal(result.status, 'PASSED');
  assert.deepEqual(result.findings, []);
  assert.equal(result.coverage.schematicNets, result.coverage.pcbNets);
});

test('a pin moved to another net is a PCB net mismatch', () => {
  const pcb = parse();
  component(pcb, 'R1').pinInfoMap['1'].net = '3V3';
  const result = diffNetlists(schematic, JSON.stringify(pcb));
  assert.equal(result.status, 'ISSUES_FOUND');
  assert.ok(result.findings.some(item => item.rule === 'PCB_NET_MISMATCH' && item.component === 'R1' && item.pin === '1'));
});

test('a pin missing from the PCB netlist is reported', () => {
  const pcb = parse();
  delete component(pcb, 'R1').pinInfoMap['2'];
  const result = diffNetlists(schematic, JSON.stringify(pcb));
  assert.equal(result.status, 'ISSUES_FOUND');
  assert.ok(result.findings.some(item => item.rule === 'PCB_PIN_MISSING' && item.component === 'R1' && item.pin === '2'));
});
