// Compare schematic and PCB netlists by connectivity, not by net name.
//
// A net is represented by the set of component pins attached to it. If the
// same pin belongs to a different connectivity group on the PCB, the PCB is
// stale, split, shorted, or otherwise not a faithful implementation of the
// schematic. This catches wiring errors that a PCB DRC alone can miss.

import { normalizeNetlist } from './audit.mjs';

function endpoint(component, pin) {
  return `${component}.${pin}`;
}

function indexNetlist(netlist) {
  const byNet = new Map();
  const byEndpoint = new Map();
  for (const component of netlist.components) {
    for (const pin of component.pins) {
      if (!pin.net) continue;
      const key = endpoint(component.designator, pin.number);
      byEndpoint.set(key, {
        component: component.designator,
        pin: pin.number,
        pinName: pin.name,
        net: pin.net,
      });
      if (!byNet.has(pin.net)) byNet.set(pin.net, []);
      byNet.get(pin.net).push(key);
    }
  }
  const signature = nets => new Map([...nets].map(([name, pins]) => [name, [...pins].sort().join('|')]));
  return { byNet, byEndpoint, signatures: signature(byNet) };
}

export function diffNetlists(schematicText, pcbText) {
  const schematic = indexNetlist(normalizeNetlist(schematicText));
  const pcb = indexNetlist(normalizeNetlist(pcbText));
  const findings = [];
  const allEndpoints = new Set([...schematic.byEndpoint.keys(), ...pcb.byEndpoint.keys()]);

  for (const key of [...allEndpoints].sort()) {
    const s = schematic.byEndpoint.get(key);
    const p = pcb.byEndpoint.get(key);
    if (s && !p) {
      findings.push({
        rule: 'PCB_PIN_MISSING',
        component: s.component,
        pin: s.pin,
        pinName: s.pinName,
        schematicNet: s.net,
        pcbNet: null,
        message: `${s.component}.${s.pin} is connected to ${s.net} in the schematic but absent from the PCB netlist.`,
      });
      continue;
    }
    if (!s && p) {
      findings.push({
        rule: 'PCB_PIN_EXTRA',
        component: p.component,
        pin: p.pin,
        pinName: p.pinName,
        schematicNet: null,
        pcbNet: p.net,
        message: `${p.component}.${p.pin} appears on PCB net ${p.net} but is not a connected pin in the schematic.`,
      });
      continue;
    }
    if (s && p && schematic.signatures.get(s.net) !== pcb.signatures.get(p.net)) {
      findings.push({
        rule: 'PCB_NET_MISMATCH',
        component: s.component,
        pin: s.pin,
        pinName: s.pinName,
        schematicNet: s.net,
        pcbNet: p.net,
        message: `${s.component}.${s.pin}: schematic net ${s.net} and PCB net ${p.net} do not have the same connected pins.`,
      });
    }
  }

  const schematicDesignators = new Set(schematic.byEndpoint.size
    ? [...schematic.byEndpoint.values()].map(item => item.component)
    : []);
  const pcbDesignators = new Set(pcb.byEndpoint.size
    ? [...pcb.byEndpoint.values()].map(item => item.component)
    : []);
  for (const designator of [...schematicDesignators].sort()) {
    if (!pcbDesignators.has(designator)) {
      findings.push({
        rule: 'PCB_COMPONENT_MISSING',
        component: designator,
        pin: null,
        pinName: null,
        schematicNet: null,
        pcbNet: null,
        message: `${designator} has connected pins in the schematic but no connected pins on the PCB.`,
      });
    }
  }

  return {
    status: findings.length ? 'ISSUES_FOUND' : 'PASSED',
    findings,
    coverage: {
      schematicComponents: schematicDesignators.size,
      pcbComponents: pcbDesignators.size,
      schematicNets: schematic.byNet.size,
      pcbNets: pcb.byNet.size,
      comparedPins: allEndpoints.size,
    },
  };
}
