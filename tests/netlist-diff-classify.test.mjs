import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyNetlistDiff } from '../src/netlist-diff-classify.mjs';
import { diffNetlists } from '../src/pcb-diff.mjs';

// Minimal JLCEDA 2.0.0 netlist builder: components is keyed by an internal id,
// the designator lives in props, and pins carry only number/name/net.
function part(designator, pins) {
  return {
    props: { Designator: designator, DeviceName: 'test' },
    altLibs: { devices: [], footprints: [] },
    pinInfoMap: Object.fromEntries(Object.entries(pins).map(([number, net]) => [number, {
      number,
      name: '',
      net,
      pinClass: '',
      pinDifferentialPairClass: '',
    }])),
  };
}

function netlist(parts) {
  return JSON.stringify({
    version: '2.0.0',
    projectId: 'test-board',
    components: Object.fromEntries(parts.map((item, index) => [`id${index}`, item])),
  });
}

// U1 fixes the net mapping (three or more connected pins are never swapped),
// R1/C1 are two-pin parts, J1 is the output connector.
const schematicParts = () => [
  part('U1', { 1: 'VCC', 2: 'SIG', 3: 'GND' }),
  part('R1', { 1: 'SIG', 2: 'GND' }),
  part('C1', { 1: 'VCC', 2: 'GND' }),
  part('J1', { 1: 'SIG', 2: 'GND' }),
];

function classify(schematic, pcb, options) {
  return classifyNetlistDiff(schematic, pcb, options);
}

for (const [ref, device] of [['D1', 'Schottky diode'], ['C9', 'polar electrolytic'], ['J8', 'connector']]) {
  test(`${device} 的引脚反转不能归因为无极性等价`, () => {
    const original = part(ref, { 1: 'SIG', 2: 'GND' }); original.props.DeviceName = device;
    const reversed = structuredClone(original); reversed.pinInfoMap['1'].net = 'GND'; reversed.pinInfoMap['2'].net = 'SIG';
    const anchors = schematicParts();
    const result = classify(netlist([...anchors, original]), netlist([...anchors, reversed]));
    assert.equal(result.status, 'DIFFERENCES');
    assert.ok(!result.pinSwaps.some(p => p.component === ref));
  });
}

test('identical netlists are equivalent and report no category', () => {
  const text = netlist(schematicParts());
  const result = classify(text, text);
  assert.equal(result.status, 'EQUIVALENT');
  assert.equal(result.counts.residualDifferences, 0);
  assert.equal(result.counts.swappedComponents, 0);
  assert.equal(result.counts.renamedComponents, 0);
  assert.equal(result.counts.renamedNets, 0);
  assert.equal(result.counts.extraPads, 0);
});

test('a renamed net is mapped one-to-one and does not count as a difference', () => {
  const pcb = netlist(schematicParts().map(item => {
    if (item.props.Designator === 'U1') return part('U1', { 1: 'VCC_3V3', 2: 'SIG', 3: 'GND' });
    if (item.props.Designator === 'C1') return part('C1', { 1: 'VCC_3V3', 2: 'GND' });
    return item;
  }));
  const result = classify(netlist(schematicParts()), pcb);
  assert.equal(result.status, 'EQUIVALENT');
  assert.equal(result.counts.renamedNets, 1);
  const mapped = result.netMapping.find(item => item.schematicNet === 'VCC');
  assert.equal(mapped.pcbNet, 'VCC_3V3');
  assert.equal(result.counts.residualDifferences, 0);
});

test('a two-pin part with pad 1/2 flipped is a swap, not a difference', () => {
  const pcb = netlist(schematicParts().map(item => {
    if (item.props.Designator === 'R1') return part('R1', { 1: 'GND', 2: 'SIG' });
    return item;
  }));
  const result = classify(netlist(schematicParts()), pcb);
  assert.equal(result.status, 'EQUIVALENT');
  assert.deepEqual(result.pinSwaps.map(item => item.component), ['R1']);
  assert.equal(result.counts.netMembershipDifferences, 0);
  // The raw per-pin comparison still reports it: the classifier explains it.
  const raw = diffNetlists(netlist(schematicParts()), pcb);
  assert.ok(raw.findings.length >= 2);
});

test('a connector renamed on the PCB is matched by its pin/net pattern', () => {
  const pcb = netlist(schematicParts().map(item => {
    if (item.props.Designator === 'J1') return part('U9', { 1: 'SIG', 2: 'GND' });
    return item;
  }));
  const result = classify(netlist(schematicParts()), pcb);
  assert.equal(result.status, 'EQUIVALENT');
  assert.deepEqual(result.componentRenames.map(item => [item.schematicDesignator, item.pcbDesignator]), [['J1', 'U9']]);
});

test('a footprint pad with no schematic symbol pin is reported, not ignored', () => {
  const pcb = netlist(schematicParts().map(item => {
    if (item.props.Designator === 'U1') return part('U1', { 1: 'VCC', 2: 'SIG', 3: 'GND', 4: 'GND' });
    return item;
  }));
  const result = classify(netlist(schematicParts()), pcb);
  assert.equal(result.status, 'EQUIVALENT');
  assert.deepEqual(result.extraPads, [{ component: 'U1', pin: '4', pcbNet: 'GND' }]);
});

test('a pin that only the PCB connects to GND stays visible', () => {
  // 原理图里 J1.2 悬空，PCB 上同位置改号成 CON1 并接了 GND：属于可解释的改号，
  // 但「只在 PCB 上接的那一脚」必须单独列出来，不能算成连通性完全一致。
  const schematic = netlist(schematicParts().map(item => (
    item.props.Designator === 'J1' ? part('J1', { 1: 'SIG', 2: '' }) : item)));
  const pcb = netlist(schematicParts().map(item => (
    item.props.Designator === 'J1' ? part('CON1', { 1: 'SIG', 2: 'GND' }) : item)));
  const result = classify(schematic, pcb);
  assert.equal(result.status, 'EQUIVALENT');
  assert.equal(result.componentRenames.length, 1);
  assert.deepEqual(result.pinsConnectedOnlyOnPcb.map(item => `${item.pcbDesignator}.${item.pin}`), ['CON1.2']);
});

test('two nets merged on the PCB is a residual difference, never explained away', () => {
  const pcb = netlist([
    part('U1', { 1: 'VCC', 2: 'VCC', 3: 'GND' }),
    part('R1', { 1: 'VCC', 2: 'GND' }),
    part('C1', { 1: 'VCC', 2: 'GND' }),
    part('J1', { 1: 'VCC', 2: 'GND' }),
  ]);
  const result = classify(netlist(schematicParts()), pcb);
  assert.equal(result.status, 'DIFFERENCES');
  assert.ok(result.residualDifferences.length > 0);
  assert.ok(result.residualDifferences.some(item => item.kind === 'pin-net-mismatch' || item.kind === 'mapping-conflict'));
});

test('a pin moved to another net on the PCB is a residual difference', () => {
  const pcb = netlist(schematicParts().map(item => {
    if (item.props.Designator === 'C1') return part('C1', { 1: 'SIG', 2: 'GND' });
    return item;
  }));
  const result = classify(netlist(schematicParts()), pcb);
  assert.equal(result.status, 'DIFFERENCES');
  assert.ok(result.residualDifferences.some(item => item.component === 'C1' && item.pin === '1'));
});

test('a swapped three-pin part cannot be explained by pin order alone', () => {
  const pcb = netlist(schematicParts().map(item => {
    if (item.props.Designator === 'U1') return part('U1', { 1: 'SIG', 2: 'VCC', 3: 'GND' });
    return item;
  }));
  const result = classify(netlist(schematicParts()), pcb);
  assert.equal(result.status, 'DIFFERENCES');
  assert.equal(result.counts.swappedComponents, 0);
  assert.ok(result.residualDifferences.length > 0);
});

test('declared mechanical duplicates do not disturb the classification', () => {
  const schematic = netlist(schematicParts());
  const parts = schematicParts();
  parts.push(part('U22', { 1: '' }));
  parts.push(part('U22', { 1: '' }));
  const pcb = netlist(parts);
  const result = classify(schematic, pcb, { mechanicalDuplicates: ['U22'] });
  assert.equal(result.status, 'EQUIVALENT');
  assert.equal(result.counts.residualDifferences, 0);
  assert.equal(result.counts.schematicComponents, 4);
});
