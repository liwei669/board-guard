import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCopperCarry, judgeLayoutResult, planMoves, rectsOverlap, translateRect, unionRect } from '../src/layout-plan.mjs';

function pad(x, y, componentId, extra = {}) {
  return { componentId, x, y, width: 20, height: 20, layer: 1, ...extra };
}

function component(id, designator, x, y, extra = {}) {
  return { id, designator, x, y, locked: false, ...extra };
}

test('unionRect 与 rectsOverlap 的基本语义', () => {
  const rect = unionRect([{ minX: 0, maxX: 10, minY: 0, maxY: 10 }, { minX: 5, maxX: 20, minY: -5, maxY: 5 }]);
  assert.deepEqual(rect, { minX: 0, maxX: 20, minY: -5, maxY: 10 });
  assert.equal(rectsOverlap({ minX: 0, maxX: 10, minY: 0, maxY: 10 }, { minX: 20, maxX: 30, minY: 0, maxY: 10 }, 10), true);
  assert.equal(rectsOverlap({ minX: 0, maxX: 10, minY: 0, maxY: 10 }, { minX: 21, maxX: 30, minY: 0, maxY: 10 }, 10), false);
  assert.deepEqual(translateRect({ minX: 0, maxX: 10, minY: 0, maxY: 10 }, 5, -5), { minX: 5, maxX: 15, minY: -5, maxY: 5 });
});

test('planMoves：接受一次安全位移并给出 API 设计位号', () => {
  const plan = planMoves({
    pads: [pad(0, 0, 'a'), pad(200, 0, 'b')],
    components: [component('a', 'ic_R1', 0, 0), component('b', 'ic_C2', 200, 0)],
    suggestions: [{ designator: 'ic_R1', dx: 50, dy: 0 }],
    options: { board: { minX: -100, maxX: 400, minY: -100, maxY: 100 } },
  });
  assert.equal(plan.moves.length, 1);
  assert.equal(plan.moves[0].designator, 'ic_R1');
  assert.equal(plan.moves[0].apiDesignator, 'R1');
  assert.deepEqual(plan.moves[0].expected, { x: 50, y: 0 });
  assert.equal(plan.moves[0].clamped, false);
});

test('planMoves：与相邻器件间距不足时拒绝', () => {
  const plan = planMoves({
    pads: [pad(0, 0, 'a'), pad(80, 0, 'b')],
    components: [component('a', 'ic_R1', 0, 0), component('b', 'ic_C2', 80, 0)],
    suggestions: [{ designator: 'ic_R1', dx: 50, dy: 0 }],
    options: { board: { minX: -100, maxX: 400, minY: -100, maxY: 100 } },
  });
  assert.equal(plan.moves.length, 0);
  assert.equal(plan.skipped[0].reason, 'clearance-conflict');
  assert.equal(plan.skipped[0].against, 'ic_C2');
});

test('planMoves：移出板内留白时拒绝', () => {
  const plan = planMoves({
    pads: [pad(0, 0, 'a'), pad(400, 0, 'b')],
    components: [component('a', 'ic_R1', 0, 0), component('b', 'ic_C2', 400, 0)],
    suggestions: [{ designator: 'ic_R1', dx: -200, dy: 0 }],
    options: { board: { minX: -100, maxX: 500, minY: -100, maxY: 100 } },
  });
  assert.equal(plan.moves.length, 0);
  assert.equal(plan.skipped[0].reason, 'out-of-board-margin');
});

test('planMoves：位移按 maxMove 限幅，并标记 clamped', () => {
  const plan = planMoves({
    pads: [pad(0, 0, 'a'), pad(2000, 0, 'b')],
    components: [component('a', 'ic_R1', 0, 0), component('b', 'ic_C2', 2000, 0)],
    suggestions: [{ designator: 'ic_R1', dx: 900, dy: 0 }],
    options: { maxMove: 120, board: { minX: -100, maxX: 2200, minY: -100, maxY: 100 } },
  });
  assert.equal(plan.moves.length, 1);
  assert.equal(plan.moves[0].dx, 120);
  assert.equal(plan.moves[0].clamped, true);
  assert.deepEqual(plan.moves[0].requested, { dx: 900, dy: 0 });
});

test('planMoves：锁定器件与过小位移被跳过', () => {
  const plan = planMoves({
    pads: [pad(0, 0, 'a'), pad(300, 0, 'b'), pad(0, 300, 'c')],
    components: [
      component('a', 'ic_R1', 0, 0, { locked: true }),
      component('b', 'ic_C2', 300, 0),
      component('c', 'ic_C3', 0, 300),
    ],
    suggestions: [
      { designator: 'ic_R1', dx: 100, dy: 0 },
      { designator: 'ic_C2', dx: 5, dy: 0 },
      { designator: 'ic_MISSING', dx: 100, dy: 0 },
    ],
    options: { board: { minX: -100, maxX: 400, minY: -100, maxY: 100 } },
  });
  const reasons = plan.skipped.map(item => item.reason);
  assert.deepEqual(reasons, ['locked', 'below-min-move', 'component-not-found']);
  assert.equal(plan.moves.length, 0);
  assert.equal(plan.reason, 'no-acceptable-move');
});

test('planMoves：maxMoves 截断', () => {
  const pads = [];
  const components = [];
  const suggestions = [];
  for (let i = 0; i < 5; i += 1) {
    pads.push(pad(i * 400, 0, `c${i}`));
    components.push(component(`c${i}`, `ic_R${i}`, i * 400, 0));
    suggestions.push({ designator: `ic_R${i}`, dx: 40, dy: 0 });
  }
  const plan = planMoves({ pads, components, suggestions, options: { maxMoves: 2, board: { minX: -100, maxX: 2000, minY: -100, maxY: 100 } } });
  assert.equal(plan.moves.length, 2);
  assert.ok(plan.skipped.some(item => item.reason === 'over-max-moves'));
});

test('judgeLayoutResult：三种结论', () => {
  const before = { drc: { totalCount: 2, rules: { CLEARANCE: 2 } }, signalLength: 1000 };
  const same = { drc: { totalCount: 2, rules: { CLEARANCE: 2 } }, signalLength: 990, netlistDiff: { status: 'PASSED', findings: [] }, appliedMoves: 3 };
  assert.deepEqual(judgeLayoutResult({ completed: false, before, after: { incompleteReason: 'save-failed' } }), { verdict: 'NOT_COMPLETED', reasons: ['save-failed'] });
  assert.deepEqual(judgeLayoutResult({ completed: true, before, after: same }), { verdict: 'NO_WORSE', reasons: [] });

  const moreDrc = judgeLayoutResult({ completed: true, before, after: { ...same, drc: { totalCount: 3, rules: { CLEARANCE: 3 } } } });
  assert.equal(moreDrc.verdict, 'WORSE');
  assert.ok(moreDrc.reasons.includes('drc-count:2->3'));

  const newRule = judgeLayoutResult({ completed: true, before, after: { ...same, drc: { totalCount: 3, rules: { CLEARANCE: 2, RATLINE: 1 } } } });
  assert.ok(newRule.reasons.includes('drc-new-rule:RATLINE'));

  const broken = judgeLayoutResult({ completed: true, before, after: { ...same, netlistDiff: { status: 'ISSUES_FOUND', findings: [1] } } });
  assert.ok(broken.reasons.includes('connectivity-changed:1'));

  const longer = judgeLayoutResult({ completed: true, before, after: { ...same, signalLength: 1100 } });
  assert.ok(longer.reasons.includes('signal-mst:1000->1100'));

  const noMove = judgeLayoutResult({ completed: true, before, after: { ...same, appliedMoves: 0 } });
  assert.equal(noMove.verdict, 'WORSE');
  assert.ok(noMove.reasons.includes('no-move-applied'));
});

test('computeCopperCarry：走线端点与过孔跟随器件', () => {
  const records = [
    { type: 'LINE', id: 'l1', data: { startX: 0, startY: 0, endX: 100, endY: 0, netName: 'N1' } },
    { type: 'LINE', id: 'l2', data: { startX: 100, startY: 0, endX: 200, endY: 0, netName: 'N1' } },
    { type: 'LINE', id: 'l3', data: { startX: 500, startY: 500, endX: 600, endY: 500, netName: 'N2' } },
    { type: 'VIA', id: 'v1', data: { centerX: 100, centerY: 0, netName: 'N1' } },
  ];
  const pads = [
    { componentId: 'a', x: 0, y: 0, width: 20, height: 20, layer: 1 },
    { componentId: 'b', x: 100, y: 0, width: 20, height: 20, layer: 1 },
  ];
  const carry = computeCopperCarry(records, pads);
  assert.deepEqual(carry.lines.map(line => [line.id, line.startComp, line.endComp]), [['l1', 'a', 'b'], ['l2', 'b', null], ['l3', null, null]]);
  assert.deepEqual(carry.byComponent.get('a'), [{ kind: 'line', id: 'l1', side: 'start', x: 0, y: 0 }]);
  assert.deepEqual(carry.byComponent.get('b').map(item => item.kind + ':' + item.id), ['line:l1', 'line:l2', 'via:v1']);
  assert.deepEqual(carry.unowned, [{ kind: 'line', id: 'l3' }]);
});
