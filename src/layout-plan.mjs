/**
 * layout-plan.mjs —— 把离线布局建议变成「可执行、可拒绝」的位移计划，并给出前后判定
 *
 * 这一层是纯函数：不启动 EDA、不读写工程，只做几何与判定，方便单测和复算。
 * 真正的写回在 scripts/apply-layout.mjs，写回对象永远是工程的**副本**。
 */

export const DEFAULT_OPTIONS = {
  maxMoves: 12,      // 一次最多移动几个器件
  maxMove: 200,      // 单轴最大位移（mil）
  minMove: 20,       // 小于该位移不值得动（mil）
  clearance: 10,     // 器件包围盒之间的最小间距（mil）
  edgeMargin: 40,    // 距板框/焊盘外接框的最小留白（mil）
};

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** 单个焊盘的外接矩形（中心坐标 + 尺寸） */
export function padRect(pad) {
  const width = Math.abs(num(pad.width));
  const height = Math.abs(num(pad.height));
  const x = num(pad.x);
  const y = num(pad.y);
  return { minX: x - width / 2, maxX: x + width / 2, minY: y - height / 2, maxY: y + height / 2 };
}

/** 一组焊盘的并集外接矩形；没有焊盘返回 null */
export function unionRect(rects) {
  if (!rects.length) return null;
  return rects.reduce((acc, rect) => ({
    minX: Math.min(acc.minX, rect.minX),
    maxX: Math.max(acc.maxX, rect.maxX),
    minY: Math.min(acc.minY, rect.minY),
    maxY: Math.max(acc.maxY, rect.maxY),
  }));
}

export function translateRect(rect, dx, dy) {
  return { minX: rect.minX + dx, maxX: rect.maxX + dx, minY: rect.minY + dy, maxY: rect.maxY + dy };
}

/** 带间距的重叠判定；间距外扩后仍相交才算冲突 */
export function rectsOverlap(a, b, clearance = 0) {
  return !(a.maxX + clearance < b.minX
    || b.maxX + clearance < a.minX
    || a.maxY + clearance < b.minY
    || b.maxY + clearance < a.minY);
}

export function rectInside(inner, outer) {
  return inner.minX >= outer.minX && inner.maxX <= outer.maxX
    && inner.minY >= outer.minY && inner.maxY <= outer.maxY;
}

/**
 * 计算「器件移动时要一起带走的铜」：落在器件焊盘上的走线端点与过孔。
 *
 * 为什么需要：整板已布线时只挪器件会立刻产生 No Connection / 间距违规。
 * 把连在该器件焊盘上的走线端点、过孔一起平移，连线关系保持不变，位移变成局部拉伸。
 *
 * @param {Array<object>} records parseEpcb2 的记录
 * @param {Array<object>} pads buildLayoutModel 的绝对坐标焊盘
 * @param {{tolerance?:number}} [options]
 * @returns {{byComponent:Map<string,Array>,lines:object[],vias:object[],unowned:object[]}}
 */
export function computeCopperCarry(records, pads, options = {}) {
  const tolerance = num(options.tolerance, 6);
  const padByComponent = new Map();
  for (const pad of pads) {
    const key = String(pad.componentId);
    if (!padByComponent.has(key)) padByComponent.set(key, []);
    padByComponent.get(key).push(pad);
  }

  // 一个坐标点可能同时压在两个器件焊盘上（例如 0Ω 电阻两端），按距离排序取最近的归属。
  function owner(x, y) {
    let best = null;
    for (const [componentId, own] of padByComponent) {
      for (const pad of own) {
        const distance = Math.hypot(num(pad.x) - x, num(pad.y) - y);
        if (distance <= tolerance && (!best || distance < best.distance)) best = { componentId, distance };
      }
    }
    return best ? best.componentId : null;
  }

  const byComponent = new Map();
  const push = (componentId, entry) => {
    if (!componentId) return;
    if (!byComponent.has(componentId)) byComponent.set(componentId, []);
    byComponent.get(componentId).push(entry);
  };

  const lines = [];
  for (const record of records) {
    if (record.type !== 'LINE') continue;
    const data = record.data || {};
    const startComp = owner(num(data.startX), num(data.startY));
    const endComp = owner(num(data.endX), num(data.endY));
    const entry = { id: String(record.id), startComp, endComp, net: data.netName || null };
    lines.push(entry);
    // 带上原始端点坐标：写回时若 primitiveId 被编辑器回收，可退化为按几何找线。
    if (startComp) push(startComp, { kind: 'line', id: entry.id, side: 'start', x: num(data.startX), y: num(data.startY) });
    if (endComp) push(endComp, { kind: 'line', id: entry.id, side: 'end', x: num(data.endX), y: num(data.endY) });
  }

  const vias = [];
  for (const record of records) {
    if (record.type !== 'VIA') continue;
    const data = record.data || {};
    const componentId = owner(num(data.centerX), num(data.centerY));
    const entry = { id: String(record.id), componentId, net: data.netName || null };
    vias.push(entry);
    if (componentId) push(componentId, { kind: 'via', id: entry.id, x: num(data.centerX), y: num(data.centerY) });
  }

  const unowned = [
    ...lines.filter(line => !line.startComp && !line.endComp).map(line => ({ kind: 'line', id: line.id })),
    ...vias.filter(via => !via.componentId).map(via => ({ kind: 'via', id: via.id })),
  ];

  return { byComponent, lines, vias, unowned };
}

/**
 * 生成位移计划。
 *
 * @param {object} input
 * @param {Array<{componentId:string,x:number,y:number,width:number,height:number,layer:number}>} input.pads 绝对坐标焊盘
 * @param {Array<{id:string,designator:string,locked:boolean}>} input.components 器件
 * @param {Array<{designator:string,dx:number,dy:number}>} input.suggestions 离线布局建议
 * @param {object} [input.options]
 * @returns {{moves:Array,skipped:Array,board:object,reason?:string}}
 */
export function planMoves({ pads = [], components = [], suggestions = [], options = {} } = {}) {
  const opt = { ...DEFAULT_OPTIONS, ...options };
  const byComponent = new Map();
  for (const pad of pads) {
    const key = String(pad.componentId);
    if (!byComponent.has(key)) byComponent.set(key, []);
    byComponent.get(key).push(pad);
  }

  const boxes = new Map();
  for (const component of components) {
    const own = byComponent.get(String(component.id)) || [];
    if (!own.length) continue;
    boxes.set(String(component.id), {
      id: String(component.id),
      designator: component.designator,
      locked: component.locked === true,
      layer: num(own[0].layer, 1),
      origin: { x: num(component.x), y: num(component.y) },
      rect: unionRect(own.map(padRect)),
    });
  }

  const allRects = [...boxes.values()].map(item => item.rect);
  const derived = unionRect(allRects);
  if (!derived) return { moves: [], skipped: [], board: null, reason: 'board-empty' };

  // 板框：优先用调用方显式给的矩形（可来自板框层解析），否则退化为「全部焊盘外接框」。
  // 留白自适应：真实板 3500mil 宽时用 edgeMargin（40），极窄的测试/异形板则按 10% 收缩，避免退化成空区间。
  const board = opt.board
    ? { minX: num(opt.board.minX), maxX: num(opt.board.maxX), minY: num(opt.board.minY), maxY: num(opt.board.maxY) }
    : derived;
  const margin = {
    minX: board.minX + Math.min(opt.edgeMargin, Math.max(0, (board.maxX - board.minX) * 0.1)),
    maxX: board.maxX - Math.min(opt.edgeMargin, Math.max(0, (board.maxX - board.minX) * 0.1)),
    minY: board.minY + Math.min(opt.edgeMargin, Math.max(0, (board.maxY - board.minY) * 0.1)),
    maxY: board.maxY - Math.min(opt.edgeMargin, Math.max(0, (board.maxY - board.minY) * 0.1)),
  };

  // 3. 逐条评估：位移限幅 → 板内留白 → 与其它器件间距 → 接受
  const moved = new Map(); // id -> 新的 rect（模拟已接受位移后的占用）
  const moves = [];
  const skipped = [];
  const byDesignator = new Map([...boxes.values()].map(item => [item.designator, item]));

  for (const suggestion of suggestions) {
    const target = byDesignator.get(suggestion.designator);
    if (!target) {
      skipped.push({ designator: suggestion.designator, reason: 'component-not-found' });
      continue;
    }
    if (target.locked) {
      skipped.push({ designator: suggestion.designator, reason: 'locked' });
      continue;
    }

    const rawDx = num(suggestion.dx);
    const rawDy = num(suggestion.dy);
    const dx = Math.round(Math.max(-opt.maxMove, Math.min(opt.maxMove, rawDx)));
    const dy = Math.round(Math.max(-opt.maxMove, Math.min(opt.maxMove, rawDy)));
    if (Math.hypot(dx, dy) < opt.minMove) {
      skipped.push({ designator: suggestion.designator, reason: 'below-min-move', dx, dy });
      continue;
    }
    if (moves.length >= opt.maxMoves) {
      skipped.push({ designator: suggestion.designator, reason: 'over-max-moves', dx, dy });
      continue;
    }

    const nextRect = translateRect(target.rect, dx, dy);
    if (!rectInside(nextRect, margin)) {
      skipped.push({ designator: suggestion.designator, reason: 'out-of-board-margin', dx, dy });
      continue;
    }

    let conflict = null;
    for (const other of boxes.values()) {
      if (other.id === target.id) continue;
      if (other.layer !== target.layer) continue;
      const otherRect = moved.get(other.id) || other.rect;
      if (rectsOverlap(nextRect, otherRect, opt.clearance)) {
        conflict = other.designator;
        break;
      }
    }
    if (conflict) {
      skipped.push({ designator: suggestion.designator, reason: 'clearance-conflict', dx, dy, against: conflict });
      continue;
    }

    moved.set(target.id, nextRect);
    moves.push({
      componentId: target.id,
      designator: target.designator,
      apiDesignator: String(target.designator).replace(/^[a-z]+_/, ''),
      dx,
      dy,
      origin: target.origin,
      before: { x: Math.round(target.rect.minX), y: Math.round(target.rect.minY) },
      after: { x: Math.round(nextRect.minX), y: Math.round(nextRect.minY) },
      expected: { x: target.origin.x + dx, y: target.origin.y + dy },
      requested: { dx: rawDx, dy: rawDy },
      clamped: dx !== rawDx || dy !== rawDy,
    });
  }

  if (!moves.length) return { moves, skipped, board, reason: 'no-acceptable-move' };
  return { moves, skipped, board };
}

/**
 * 前后对照判定：只允许三种结论，不允许「跑了一半也算好」。
 *
 * @param {object} input
 * @param {boolean} input.completed 全流程是否跑完（打开/移动/保存/重开/DRC/网表/离线复审都成功）
 * @param {object} input.before
 * @param {object} input.after
 * @returns {{verdict:'NO_WORSE'|'WORSE'|'NOT_COMPLETED',reasons:string[]}}
 */
export function judgeLayoutResult({ completed, before = {}, after = {} } = {}) {
  if (!completed) {
    return { verdict: 'NOT_COMPLETED', reasons: after.incompleteReason ? [after.incompleteReason] : ['pipeline-incomplete'] };
  }
  const reasons = [];

  const beforeDrc = num(before.drc?.totalCount);
  const afterDrc = num(after.drc?.totalCount);
  if (afterDrc > beforeDrc) reasons.push(`drc-count:${beforeDrc}->${afterDrc}`);

  const beforeRules = before.drc?.rules || {};
  const afterRules = after.drc?.rules || {};
  for (const [rule, count] of Object.entries(afterRules)) {
    if (num(count) > num(beforeRules[rule])) reasons.push(`drc-new-rule:${rule}`);
  }

  if (after.netlistDiff && after.netlistDiff.status !== 'PASSED') {
    const count = after.netlistDiff.findings?.length ?? 0;
    reasons.push(`connectivity-changed:${count}`);
  }

  const beforeSignal = num(before.signalLength);
  const afterSignal = num(after.signalLength);
  if (afterSignal > beforeSignal + 1) reasons.push(`signal-mst:${beforeSignal}->${afterSignal}`);

  const beforeApplied = num(after.appliedMoves ?? before.appliedMoves);
  if (beforeApplied === 0) reasons.push('no-move-applied');

  return { verdict: reasons.length ? 'WORSE' : 'NO_WORSE', reasons };
}