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

function addPinless(parsed, id, designator) {
  parsed.components[id] = {
    props: { Designator: designator, DeviceName: 'M3' },
    altLibs: { devices: [], footprints: [] },
    pinInfoMap: { 1: { name: '', number: '1', net: '', pinClass: '', pinDifferentialPairClass: '' } },
  };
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

test('declared mechanical repeats are skipped only when they carry no nets', () => {
  const pcb = parse();
  for (const n of [1, 2, 3, 4]) addPinless(pcb, `mech${n}`, 'U22');
  const result = diffNetlists(schematic, JSON.stringify(pcb), { mechanicalDuplicates: ['U22'] });
  assert.equal(result.status, 'PASSED');
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.skippedMechanical, [{ designator: 'U22', instances: 4, pins: 4, connectedPins: 0 }]);
  assert.equal(result.coverage.mechanicalInstances, 4);
});

test('an undeclared repeated designator is still rejected', () => {
  const pcb = parse();
  addPinless(pcb, 'mech1', 'U22');
  addPinless(pcb, 'mech2', 'U22');
  assert.throws(() => diffNetlists(schematic, JSON.stringify(pcb)), /Missing or duplicate designator: U22/);
});

test('a declared mechanical repeat that has a net is rejected instead of skipped', () => {
  const pcb = parse();
  addPinless(pcb, 'mech1', 'U22');
  addPinless(pcb, 'mech2', 'U22');
  pcb.components.mech2.pinInfoMap['1'].net = 'GND';
  assert.throws(
    () => diffNetlists(schematic, JSON.stringify(pcb), { mechanicalDuplicates: ['U22'] }),
    /Declared mechanical duplicate U22 has a connected pin: U22\.1 -> GND/,
  );
});

test('a mechanical declaration for a designator that exists in neither netlist is rejected', () => {
  assert.throws(
    () => diffNetlists(schematic, schematic, { mechanicalDuplicates: ['U99'] }),
    /mechanicalDuplicates references designators not present in either netlist: U99/,
  );
});
