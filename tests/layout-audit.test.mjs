import test from 'node:test';
import assert from 'node:assert/strict';
import { auditLayout, designatorsFromNetlist, parseEpcb2 } from '../src/layout-audit.mjs';

const record = (type, id, data) => `${JSON.stringify({ type, id })}||${JSON.stringify(data)}|`;

function component(id, designator, x, y, angle = 0) {
  return record('COMPONENT', id, {
    x,
    y,
    angle,
    layerId: 1,
    attrs: { 'Unique ID': designator, DeviceName: JSON.stringify({ name: 'test' }) },
  });
}

function pad(id, num, x, y) {
  return record('PAD', id, { num, centerX: x, centerY: y, defaultPad: { width: 10, height: 10 } });
}

function padNet(componentId, pin, padId, net) {
  return record('PAD_NET', JSON.stringify(['PAD_NET', componentId, pin, padId]), { padNet: net });
}

test('parseEpcb2 reads type and data records', () => {
  const rows = parseEpcb2([component('c1', 'C1', 0, 0), pad('p1', '1', 0, 0)].join('\n'));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].type, 'COMPONENT');
  assert.equal(rows[0].data.attrs['Unique ID'], 'C1');
  assert.equal(rows[1].type, 'PAD');
});

test('auditLayout keeps net length and suggests moving two components together', () => {
  const text = [
    component('c1', 'C1', 0, 0),
    component('c2', 'C2', 1000, 0),
    pad('p1', '1', 0, 0),
    pad('p2', '1', 0, 0),
    padNet('c1', '1', 'p1', 'N1'),
    padNet('c2', '1', 'p2', 'N1'),
  ].join('\n');
  const result = auditLayout(text);
  assert.equal(result.components, 2);
  assert.equal(result.pads, 2);
  assert.equal(result.nets, 1);
  assert.equal(result.totalNetLength, 1000);
  assert.equal(result.suggestions.length, 2);
  assert.equal(result.suggestions[0].dx, 200);
  assert.equal(result.suggestions[1].dx, -200);
  assert.equal(result.estimatedReduction, 400);
});

test('auditLayout counts pads that reference missing components', () => {
  const text = [
    component('c1', 'C1', 0, 0),
    pad('p1', '1', 0, 0),
    padNet('missing', '1', 'p1', 'N1'),
  ].join('\n');
  const result = auditLayout(text);
  assert.equal(result.pads, 0);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].reason, 'component-missing');
});

test('designatorsFromNetlist maps netlist component keys to designators', () => {
  const netlist = JSON.stringify({ components: { gge43: { props: { Designator: 'C1101' } }, gge44: { props: {} } } });
  const map = designatorsFromNetlist(netlist);
  assert.equal(map.get('gge43'), 'C1101');
  assert.equal(map.has('gge44'), false);
  assert.equal(designatorsFromNetlist('not json').size, 0);
});

test('auditLayout prefers netlist designators over the opaque on-disk unique id', () => {
  const text = [
    record('COMPONENT', 'abc123', {
      x: 0, y: 0, angle: 0, layerId: 1,
      attrs: { 'Unique ID': 'gge43', DeviceName: JSON.stringify({ name: 'test' }) },
    }),
    record('COMPONENT', 'def456', {
      x: 1000, y: 0, angle: 0, layerId: 1,
      attrs: { 'Unique ID': 'gge44', DeviceName: JSON.stringify({ name: 'test' }) },
    }),
    pad('p1', '1', 0, 0),
    pad('p2', '1', 0, 0),
    padNet('abc123', '1', 'p1', 'N1'),
    padNet('def456', '1', 'p2', 'N1'),
  ].join('\n');
  const designators = designatorsFromNetlist(JSON.stringify({
    components: { gge43: { props: { Designator: 'C1101' } }, gge44: { props: { Designator: 'C1102' } } },
  }));
  const withMap = auditLayout(text, { designators });
  assert.deepEqual(withMap.suggestions.map(item => item.designator).sort(), ['C1101', 'C1102']);
  const withoutMap = auditLayout(text);
  assert.deepEqual(withoutMap.suggestions.map(item => item.designator).sort(), ['gge43', 'gge44']);
});
