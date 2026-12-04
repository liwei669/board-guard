/**
 * layout-audit.mjs —— 离线布局审查
 *
 * 直接读嘉立创 EDA 的 `.epcb2` 文本记录，不启动 EDA，不修改工程。
 * 输出的是“按焊盘位置估算的最小连接长度”和器件位移建议，不是自动布线结果。
 *
 * 记录格式：每行 `{"type":"..."}||{...}|`，字段随版本变化，缺字段时跳过而不是猜。
 */

const EPSILON = 1e-6;

function parseJson(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function parseId(value) {
  const parsed = parseJson(value, value);
  return Array.isArray(parsed) ? parsed : [parsed];
}

export function parseEpcb2(text) {
  const records = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const splitAt = line.indexOf('||');
    if (splitAt < 0) continue;
    const head = parseJson(line.slice(0, splitAt).trim().replace(/\|+$/, ''), null);
    const body = parseJson(line.slice(splitAt + 2).trim().replace(/\|+$/, ''), {});
    if (!head || !head.type) continue;
    records.push({ type: head.type, id: head.id, data: body || {} });
  }
  return records;
}

function rotate(x, y, degrees) {
  const radians = (Number(degrees) || 0) * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

// 真实工程的 `.epcb2` 里 `attrs["Unique ID"]` 是编辑器内部 ID（`gge43`、`ic_C1`），
// 不是 `R1001` 这种位号。位号在 PCB 网表的 `props.Designator` 里，网表组件 key 正好就是
// 这个 unique id，所以优先用网表映射，其次才退回 `.epcb2` 自带的字段。
const DESIGNATOR_PATTERN = /^[A-Z]{1,3}\d{1,4}$/;

export function designatorsFromNetlist(netlistText) {
  const map = new Map();
  let parsed = null;
  try {
    parsed = JSON.parse(String(netlistText || '').replace(/^\uFEFF/, ''));
  } catch {
    return map;
  }
  for (const [id, component] of Object.entries(parsed?.components ?? {})) {
    const designator = component?.props?.Designator;
    if (designator) map.set(String(id), String(designator));
  }
  return map;
}

function resolveDesignator(attrs, device, id, designators) {
  const uniqueId = String(attrs['Unique ID'] ?? '');
  const candidates = [
    // 网表组件 key 是 `attrs["Unique ID"]`；旧版本也可能直接用记录 id。
    designators?.get(uniqueId),
    designators?.get(String(id)),
    attrs.Designator,
    uniqueId,
    device.name,
  ];
  for (const candidate of candidates) {
    const text = String(candidate ?? '').trim();
    if (DESIGNATOR_PATTERN.test(text)) return text;
  }
  for (const candidate of candidates) {
    const text = String(candidate ?? '').trim();
    if (text) return text;
  }
  return String(id);
}

function buildModel(records, designators = new Map()) {
  const components = new Map();
  const pads = new Map();

  for (const record of records) {
    if (record.type === 'COMPONENT') {
      const data = record.data || {};
      const attrs = data.attrs || {};
      const device = parseJson(attrs.DeviceName, {}) || {};
      components.set(String(record.id), {
        id: String(record.id),
        designator: resolveDesignator(attrs, device, record.id, designators),
        name: device.name || '',
        x: Number(data.x) || 0,
        y: Number(data.y) || 0,
        angle: Number(data.angle) || 0,
        layer: Number(data.layerId) || 1,
        locked: data.locked === true,
      });
    } else if (record.type === 'PAD') {
      const data = record.data || {};
      const shape = data.defaultPad || {};
      pads.set(String(record.id), {
        id: String(record.id),
        number: String(data.num ?? ''),
        x: Number(data.centerX) || 0,
        y: Number(data.centerY) || 0,
        width: Number(shape.width) || 0,
        height: Number(shape.height) || 0,
      });
    }
  }

  const placements = [];
  const missing = [];
  for (const record of records) {
    if (record.type !== 'PAD_NET') continue;
    const key = parseId(record.id);
    const [, componentId, pinNumber, padId] = key;
    const component = components.get(String(componentId));
    const pad = pads.get(String(padId));
    if (!component || !pad) {
      missing.push({ record: record.id, componentId, pinNumber, padId, reason: !component ? 'component-missing' : 'pad-missing' });
      continue;
    }
    const local = rotate(pad.x, pad.y, component.angle);
    placements.push({
      componentId: component.id,
      designator: component.designator,
      pin: pad.number || String(pinNumber ?? ''),
      net: String(record.data?.padNet || ''),
      x: component.x + local.x,
      y: component.y + local.y,
      width: pad.width,
      height: pad.height,
      layer: component.layer,
    });
  }

  const byNet = new Map();
  for (const pad of placements) {
    if (!pad.net || pad.net === '0') continue;
    if (!byNet.has(pad.net)) byNet.set(pad.net, []);
    byNet.get(pad.net).push(pad);
  }
  return { components: [...components.values()], pads: placements, nets: byNet, missing };
}

/**
 * 供写回计划复用的模型构建：器件 + 绝对坐标焊盘 + 网络分组。
 * @param {string} text `.epcb2` 文本
 */
export function buildLayoutModel(text, options = {}) {
  return buildModel(parseEpcb2(text), options.designators ?? new Map());
}

function mstEdges(pads) {
  if (pads.length < 2) return [];
  const visited = new Set([0]);
  const edges = [];
  while (visited.size < pads.length) {
    let best = null;
    for (const i of visited) {
      for (let j = 0; j < pads.length; j += 1) {
        if (visited.has(j)) continue;
        const length = Math.hypot(pads[i].x - pads[j].x, pads[i].y - pads[j].y);
        if (!best || length < best.length) best = { a: i, b: j, length };
      }
    }
    if (!best) break;
    visited.add(best.b);
    edges.push({
      a: pads[best.a],
      b: pads[best.b],
      length: best.length,
    });
  }
  return edges;
}

function netMetrics(nets) {
  const rows = [];
  for (const [net, pads] of nets) {
    const edges = mstEdges(pads);
    rows.push({
      net,
      pads: pads.length,
      length: edges.reduce((sum, edge) => sum + edge.length, 0),
      edges,
    });
  }
  rows.sort((a, b) => b.length - a.length);
  return rows;
}

function clamp(value, limit = 500) {
  return Math.max(-limit, Math.min(limit, value));
}

function isPowerNet(net) {
  return /^(GND|AGND|DGND|VCC|VDD|VSS|\+\d|\+[A-Z])/i.test(String(net || ''));
}

function isMovable(component) {
  const text = `${component.designator || ''} ${component.name || ''}`;
  if (/(^|_)J(P)?\d/i.test(component.designator || '')) return false;
  return !/(BUTTON|CONNECTOR|HEADER|SWITCH|TEST\s*POINT|MOUNT|USB|JACK|SMA|BNC|ANTENNA|RELAY|ENABLE)/i.test(text);
}

function suggestPlacements(model, rows) {
  const pulls = new Map();
  const ensure = componentId => {
    if (!pulls.has(componentId)) pulls.set(componentId, { sx: 0, sy: 0, count: 0, nets: new Set() });
    return pulls.get(componentId);
  };
  for (const row of rows) {
    for (const edge of row.edges) {
      const a = ensure(edge.a.componentId);
      a.sx += edge.b.x;
      a.sy += edge.b.y;
      a.count += 1;
      a.nets.add(row.net);
      const b = ensure(edge.b.componentId);
      b.sx += edge.a.x;
      b.sy += edge.a.y;
      b.count += 1;
      b.nets.add(row.net);
    }
  }

  const byComponent = new Map();
  for (const pad of model.pads) {
    if (!byComponent.has(pad.componentId)) byComponent.set(pad.componentId, []);
    byComponent.get(pad.componentId).push(pad);
  }

  const suggestions = [];
  for (const component of model.components) {
    if (!isMovable(component)) continue;
    const ownPads = byComponent.get(component.id) || [];
    const pull = pulls.get(component.id);
    if (!ownPads.length || !pull || !pull.count) continue;
    const currentX = ownPads.reduce((sum, pad) => sum + pad.x, 0) / ownPads.length;
    const currentY = ownPads.reduce((sum, pad) => sum + pad.y, 0) / ownPads.length;
    const targetX = pull.sx / pull.count;
    const targetY = pull.sy / pull.count;
    const dx = Math.round(clamp((targetX - currentX) * 0.2));
    const dy = Math.round(clamp((targetY - currentY) * 0.2));
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    suggestions.push({
      designator: component.designator,
      name: component.name,
      x: Math.round(currentX),
      y: Math.round(currentY),
      dx,
      dy,
      pads: ownPads.length,
      nets: [...pull.nets].slice(0, 8),
    });
  }
  suggestions.sort((a, b) => Math.hypot(b.dx, b.dy) - Math.hypot(a.dx, a.dy));
  return suggestions;
}

function movedNets(model, suggestions) {
  const offsets = new Map(suggestions.map(item => [item.designator, item]));
  const nets = new Map();
  for (const pad of model.pads) {
    if (!pad.net || pad.net === '0') continue;
    const suggestion = offsets.get(pad.designator);
    const moved = {
      ...pad,
      x: pad.x + (suggestion?.dx || 0),
      y: pad.y + (suggestion?.dy || 0),
    };
    if (!nets.has(pad.net)) nets.set(pad.net, []);
    nets.get(pad.net).push(moved);
  }
  return nets;
}

/**
 * @param {string} text `.epcb2` 文本
 * @param {{maxSuggestions?: number}} options
 */
export function auditLayout(text, options = {}) {
  const records = parseEpcb2(text);
  const model = buildModel(records, options.designators ?? new Map());
  const rows = netMetrics(model.nets);
  const signalRows = rows.filter(row => !isPowerNet(row.net));
  const beforeLength = rows.reduce((sum, row) => sum + row.length, 0);
  const beforeSignalLength = signalRows.reduce((sum, row) => sum + row.length, 0);
  const suggestions = suggestPlacements(model, signalRows).slice(0, options.maxSuggestions ?? 20);
  const afterRows = netMetrics(movedNets(model, suggestions));
  const afterSignalRows = afterRows.filter(row => !isPowerNet(row.net));
  const afterLength = afterRows.reduce((sum, row) => sum + row.length, 0);
  const afterSignalLength = afterSignalRows.reduce((sum, row) => sum + row.length, 0);

  return {
    method: 'pad-position-mst',
    note: '离线读 .epcb2，按焊盘位置估算最小连接长度；dx/dy 只是建议，未检查碰撞、keepout、连接器方向和布线。GND/电源网络不参与位移建议，避免把铺铜当成飞线优化。',
    components: model.components.length,
    pads: model.pads.length,
    nets: model.nets.size,
    missing: model.missing,
    totalNetLength: beforeLength,
    totalSignalLength: beforeSignalLength,
    estimatedAfterNetLength: afterLength,
    estimatedAfterSignalLength: afterSignalLength,
    estimatedReduction: beforeSignalLength - afterSignalLength,
    topNets: rows.slice(0, 10).map(({ net, pads, length }) => ({ net, pads, length, power: isPowerNet(net) })),
    suggestions,
  };
}
