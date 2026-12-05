// Explain a schematic↔PCB netlist diff instead of only counting it.
//
// src/pcb-diff.mjs answers "are these two netlists connected the same way?" one
// pin at a time. On a real board that comparison is too literal: PCB net names
// often come from pad names, two-pin passives may have pad 1/2 flipped against
// the symbol, and a footprint may carry thermal/EP pads the schematic symbol
// does not draw. Each of those still produces dozens of pin findings even
// though the copper is electrically identical.
//
// This module re-derives the difference in connectivity terms and groups it:
//   * net renaming (same pin set, different net name),
//   * two-pin pin-order swap (electrically equivalent for non-polarised parts),
//   * component designator rename (same footprint, same nets, new designator),
//   * pins that only the PCB connects (unconnected in the schematic),
//   * footprint pads with no schematic symbol counterpart,
// and whatever is left is reported as a residual difference — the only bucket
// that can indicate a real connectivity problem. Residual is never inferred
// away: if the mapping cannot be proven, the difference stays in the report.

import { normalizeNetlist } from './audit.mjs';
import { classifyComponent } from './families.mjs';

function index(netlist) {
  const byDesignator = new Map();
  const byEndpoint = new Map();
  for (const component of netlist.components) {
    if (component.mechanical) continue;
    byDesignator.set(component.designator, component);
    for (const pin of component.pins) {
      if (!pin.net) continue;
      byEndpoint.set(`${component.designator}.${pin.number}`, {
        component: component.designator,
        pin: pin.number,
        name: pin.name,
        net: pin.net,
      });
    }
  }
  return { byDesignator, byEndpoint };
}

function connectedPins(component) {
  return component ? component.pins.filter(pin => pin.net) : [];
}

function pinNumbers(component) {
  return new Set(component ? component.pins.map(pin => pin.number) : []);
}

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

export function classifyNetlistDiff(schematicText, pcbText, options = {}) {
  const netlistOptions = { mechanicalDuplicates: options.mechanicalDuplicates };
  const schematic = index(normalizeNetlist(schematicText, netlistOptions));
  const pcb = index(normalizeNetlist(pcbText, netlistOptions));

  // net mapping: schematic net name -> PCB net name, plus the evidence that
  // established it (a mapping with no evidence is never invented).
  const mapping = new Map();
  const reverse = new Map();
  const evidence = new Map();
  const conflicts = [];

  const record = (schematicNet, pcbNet, endpoint) => {
    if (!schematicNet || !pcbNet) return false;
    const forward = mapping.get(schematicNet);
    const backward = reverse.get(pcbNet);
    if (forward !== undefined && forward !== pcbNet) {
      conflicts.push(`${endpoint}: ${schematicNet} -> ${pcbNet} contradicts ${schematicNet} -> ${forward}`);
      return false;
    }
    if (backward !== undefined && backward !== schematicNet) {
      conflicts.push(`${endpoint}: ${pcbNet} -> ${schematicNet} contradicts ${pcbNet} -> ${backward}`);
      return false;
    }
    if (forward === pcbNet) {
      evidence.get(schematicNet).push(endpoint);
      return false;
    }
    mapping.set(schematicNet, pcbNet);
    reverse.set(pcbNet, schematicNet);
    evidence.set(schematicNet, [endpoint]);
    return true;
  };

  // 1. same-name evidence: one shared endpoint whose two net names agree.
  for (const [endpoint, s] of schematic.byEndpoint) {
    const p = pcb.byEndpoint.get(endpoint);
    if (!p || s.net !== p.net) continue;
    record(s.net, p.net, endpoint);
  }

  // 2. anchor evidence: pins of parts with three or more connected pins are
  //    not plausibly swapped, so they fix the mapping for the rest of the board.
  for (const [designator, sc] of schematic.byDesignator) {
    const pc = pcb.byDesignator.get(designator);
    if (!pc) continue;
    if (connectedPins(sc).length < 3 || connectedPins(pc).length < 3) continue;
    for (const pin of connectedPins(sc)) {
      const p = pcb.byEndpoint.get(`${designator}.${pin.number}`);
      if (!p) continue;
      record(pin.net, p.net, `${designator}.${pin.number}`);
    }
  }

  // 3. propagate through two-pin parts: an already-known net fixes the other
  //    net of the same part, taking the pin position into account.
  const twoPin = [];
  for (const [designator, sc] of schematic.byDesignator) {
    const pc = pcb.byDesignator.get(designator);
    if (!pc) continue;
    const sp = connectedPins(sc);
    const pp = connectedPins(pc);
    if (sp.length !== 2 || pp.length !== 2) continue;
    // 只有无极性电阻允许任意 1/2 交换。电容还需明确的无极性证据，不能靠 C 位号猜。
    const nonPolar = component => classifyComponent(component).family === 'resistor'
      || (classifyComponent(component).family === 'capacitor'
        && /\b(?:C0G|NP0|X[578][RS]|film|ceramic)\b/i.test([component.props.Value, component.props.DeviceName, component.props.Name].join(' '))
        && !/electroly|tantal|polar/i.test([component.props.Value, component.props.DeviceName, component.props.Name].join(' ')));
    if (!nonPolar(sc) || !nonPolar(pc)) continue;
    twoPin.push({ designator, schematicPins: sp, pcbPins: pp });
  }
  for (let round = 0; round < 100; round += 1) {
    let changed = false;
    for (const entry of twoPin) {
      const sNets = entry.schematicPins.map(pin => pin.net);
      const pNets = entry.pcbPins.map(pin => pin.net);
      const forward = [mapping.get(sNets[0]), mapping.get(sNets[1])];
      if (forward[0] !== undefined && forward[1] === undefined) {
        const target = pNets[0] === forward[0] ? pNets[1] : pNets[0];
        const endpoint = `${entry.designator}.${entry.schematicPins[1].number}`;
        if (record(sNets[1], target, endpoint)) changed = true;
      } else if (forward[1] !== undefined && forward[0] === undefined) {
        const target = pNets[1] === forward[1] ? pNets[0] : pNets[1];
        const endpoint = `${entry.designator}.${entry.schematicPins[0].number}`;
        if (record(sNets[0], target, endpoint)) changed = true;
      }
    }
    if (!changed) break;
  }

  // 4. two-pin orientation: with the net mapping in place, a part whose pin 1
  //    carries the net that pin 2 should carry (and vice versa) is a swap.
  const pinSwaps = [];
  const pinMaps = new Map();
  for (const entry of twoPin) {
    const sNets = entry.schematicPins.map(pin => pin.net);
    const pNets = entry.pcbPins.map(pin => pin.net);
    const forward = [mapping.get(sNets[0]), mapping.get(sNets[1])];
    if (forward[0] === pNets[0] && forward[1] === pNets[1]) {
      pinMaps.set(entry.designator, new Map([
        [entry.pcbPins[0].number, entry.schematicPins[0].number],
        [entry.pcbPins[1].number, entry.schematicPins[1].number],
      ]));
      continue;
    }
    if (forward[0] === pNets[1] && forward[1] === pNets[0]) {
      pinSwaps.push({
        component: entry.designator,
        schematicNets: [...sNets],
        pcbNets: [...pNets],
      });
      pinMaps.set(entry.designator, new Map([
        [entry.pcbPins[0].number, entry.schematicPins[1].number],
        [entry.pcbPins[1].number, entry.schematicPins[0].number],
      ]));
      continue;
    }
    pinMaps.set(entry.designator, new Map([
      [entry.pcbPins[0].number, entry.schematicPins[0].number],
      [entry.pcbPins[1].number, entry.schematicPins[1].number],
    ]));
  }

  // 5. components present on only one side: prove a rename by matching the
  //    per-pin nets of the two candidates, allowing pins the PCB connects and
  //    the schematic leaves open (that stays visible as its own note).
  const residual = [];
  const componentRenames = [];
  const extraPads = [];
  const schDesignators = new Set(schematic.byDesignator.keys());
  const pcbDesignators = new Set(pcb.byDesignator.keys());
  const schOnly = [...schDesignators].filter(d => !pcbDesignators.has(d)).sort();
  const pcbOnly = [...pcbDesignators].filter(d => !schDesignators.has(d)).sort();
  const renameSchematicToPcb = new Map();
  const renamePcbToSchematic = new Map();
  const unmatchedPcb = new Set(pcbOnly);

  for (const designator of schOnly) {
    const sc = schematic.byDesignator.get(designator);
    const candidates = [];
    for (const other of unmatchedPcb) {
      const pc = pcb.byDesignator.get(other);
      if (pinNumbers(sc).size !== pinNumbers(pc).size) continue;
      const pinsConnectedOnlyOnPcb = [];
      let matches = true;
      for (const pin of sc.pins) {
        const counterpart = pc.pins.find(item => item.number === pin.number);
        if (!counterpart) { matches = false; break; }
        if (!pin.net) {
          if (counterpart.net) pinsConnectedOnlyOnPcb.push(`${counterpart.number}:${counterpart.net}`);
          continue;
        }
        const expected = reverse.get(counterpart.net) ?? counterpart.net;
        if (expected !== pin.net) { matches = false; break; }
      }
      if (!matches) continue;
      const pcbOnlyPins = pc.pins.filter(pin => !pin.net && sc.pins.find(item => item.number === pin.number)?.net);
      if (pcbOnlyPins.length) continue;
      candidates.push({ designator: other, pinsConnectedOnlyOnPcb });
    }
    if (candidates.length === 1) {
      const candidate = candidates[0];
      unmatchedPcb.delete(candidate.designator);
      renameSchematicToPcb.set(designator, candidate.designator);
      renamePcbToSchematic.set(candidate.designator, designator);
      componentRenames.push({
        schematicDesignator: designator,
        pcbDesignator: candidate.designator,
        schematicNets: [...new Set(connectedPins(sc).map(pin => pin.net))].sort(),
        pcbNets: [...new Set(connectedPins(pcb.byDesignator.get(candidate.designator)).map(pin => pin.net))].sort(),
        pinsConnectedOnlyOnPcb: candidate.pinsConnectedOnlyOnPcb,
      });
    } else {
      residual.push({
        kind: 'component-missing-on-pcb',
        component: designator,
        message: candidates.length
          ? `${designator} matches ${candidates.length} PCB components; no unique rename can be proven`
          : `${designator} has connected pins in the schematic but no matching component on the PCB`,
      });
    }
  }
  for (const designator of unmatchedPcb) {
    residual.push({
      kind: 'component-missing-on-schematic',
      component: designator,
      message: `${designator} exists on the PCB but no schematic component could be matched to it`,
    });
  }

  // 6. footprint pads without a schematic symbol counterpart (thermal/EP pads).
  for (const [designator, sc] of schematic.byDesignator) {
    const pc = pcb.byDesignator.get(designator);
    if (!pc) continue;
    const known = pinNumbers(sc);
    for (const pin of pc.pins) {
      if (known.has(pin.number)) continue;
      extraPads.push({
        component: designator,
        pin: pin.number,
        pcbNet: pin.net,
      });
    }
    for (const pin of sc.pins) {
      if (pinNumbers(pc).has(pin.number)) continue;
      residual.push({
        kind: 'pin-missing-on-pcb',
        component: designator,
        pin: pin.number,
        schematicNet: pin.net,
        message: `${designator}.${pin.number} exists in the schematic symbol but not in the PCB footprint`,
      });
    }
  }

  // 7. endpoint-level validation: every PCB endpoint must land on the net the
  //    mapping predicts, after translating a PCB pad back to its symbol pin.
  const extraPadKeys = new Set(extraPads.map(item => `${item.component}.${item.pin}`));
  const explainedPcbDesignators = new Set([...pcbDesignators].filter(d => !unmatchedPcb.has(d)));
  const pcbOnlyConnectionKeys = new Set();
  for (const rename of componentRenames) {
    for (const entry of rename.pinsConnectedOnlyOnPcb) {
      pcbOnlyConnectionKeys.add(`${rename.pcbDesignator}.${entry.split(':')[0]}`);
    }
  }
  for (const [endpoint, p] of pcb.byEndpoint) {
    if (extraPadKeys.has(endpoint)) continue;
    if (pcbOnlyConnectionKeys.has(endpoint)) continue;
    if (!explainedPcbDesignators.has(p.component)) continue;
    const designator = renamePcbToSchematic.get(p.component) ?? p.component;
    const pinMap = pinMaps.get(designator);
    const schematicPin = pinMap ? pinMap.get(p.pin) : p.pin;
    const s = schematic.byEndpoint.get(`${designator}.${schematicPin}`);
    if (!s) {
      residual.push({
        kind: 'pcb-pin-without-schematic-pin',
        component: p.component,
        pin: p.pin,
        pcbNet: p.net,
        message: `${endpoint} is connected on the PCB but its symbol pin has no net in the schematic`,
      });
      continue;
    }
    const forward = mapping.get(s.net);
    if (forward === p.net) continue;
    residual.push({
      kind: 'pin-net-mismatch',
      component: p.component,
      pin: p.pin,
      schematicNet: s.net,
      pcbNet: p.net,
      message: `${endpoint}: schematic ${s.net} maps to ${forward ?? '(unmapped)'} but the PCB has ${p.net}`,
    });
  }

  // 8. net-level validation: a mapping is only credible if the two nets hold
  //    the same pins once renames, swaps and extra pads are normalised.
  const netChecks = [];
  for (const [schematicNet, pcbNet] of mapping) {
    const pcbMembers = new Set();
    for (const [endpoint, p] of pcb.byEndpoint) {
      if (p.net !== pcbNet) continue;
      if (extraPadKeys.has(endpoint)) continue;
      if (!explainedPcbDesignators.has(p.component)) continue;
      if (pcbOnlyConnectionKeys.has(endpoint)) continue;
      const designator = renamePcbToSchematic.get(p.component) ?? p.component;
      const pinMap = pinMaps.get(designator);
      const schematicPin = pinMap ? pinMap.get(p.pin) : p.pin;
      pcbMembers.add(`${designator}.${schematicPin}`);
    }
    const schematicMembers = new Set();
    for (const [endpoint, s] of schematic.byEndpoint) {
      if (s.net !== schematicNet) continue;
      schematicMembers.add(endpoint);
    }
    if (setsEqual(schematicMembers, pcbMembers)) continue;
    const missing = [...schematicMembers].filter(item => !pcbMembers.has(item)).sort();
    const extra = [...pcbMembers].filter(item => !schematicMembers.has(item)).sort();
    netChecks.push({
      schematicNet,
      pcbNet,
      missingPins: missing,
      extraPins: extra,
      message: `net ${schematicNet} (PCB ${pcbNet}) does not hold the same pins: ${missing.length} missing, ${extra.length} extra`,
    });
  }
  for (const conflict of conflicts) residual.push({ kind: 'mapping-conflict', message: conflict });

  const unmappedSchematicNets = [...new Set([...schematic.byEndpoint.values()].map(item => item.net))]
    .filter(net => !mapping.has(net));
  const unmappedPcbNets = [...new Set([...pcb.byEndpoint.values()].map(item => item.net))]
    .filter(net => !reverse.has(net));
  for (const net of unmappedSchematicNets) {
    residual.push({ kind: 'net-unmapped', schematicNet: net, message: `schematic net ${net} has no PCB counterpart` });
  }
  for (const net of unmappedPcbNets) {
    residual.push({ kind: 'net-unmapped', pcbNet: net, message: `PCB net ${net} has no schematic counterpart` });
  }

  const counts = {
    schematicComponents: schematic.byDesignator.size,
    pcbComponents: pcb.byDesignator.size,
    schematicNets: unmappedSchematicNets.length + mapping.size,
    pcbNets: unmappedPcbNets.length + reverse.size,
    mappedNets: mapping.size,
    renamedNets: [...mapping].filter(([s, p]) => s !== p).length,
    swappedComponents: pinSwaps.length,
    renamedComponents: componentRenames.length,
    extraPads: extraPads.length,
    pinsConnectedOnlyOnPcb: componentRenames.reduce((sum, item) => sum + item.pinsConnectedOnlyOnPcb.length, 0),
    residualDifferences: residual.length,
    netMembershipDifferences: netChecks.length,
  };

  const netMapping = [...mapping].map(([schematicNet, pcbNet]) => ({
    schematicNet,
    pcbNet,
    renamed: schematicNet !== pcbNet,
    evidenceCount: evidence.get(schematicNet)?.length ?? 0,
  })).sort((a, b) => a.schematicNet.localeCompare(b.schematicNet, 'en'));

  return {
    status: residual.length || netChecks.length ? 'DIFFERENCES' : 'EQUIVALENT',
    counts,
    netMapping,
    pinSwaps,
    componentRenames,
    pinsConnectedOnlyOnPcb: componentRenames.flatMap(item => item.pinsConnectedOnlyOnPcb.map(entry => {
      const [pin, pcbNet] = entry.split(':');
      return { schematicDesignator: item.schematicDesignator, pcbDesignator: item.pcbDesignator, pin, pcbNet };
    })),
    extraPads,
    netChecks,
    residualDifferences: residual,
  };
}
