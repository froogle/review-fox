import type { Diagram, DiagramGroup, DiagramLayer, DiagramNode } from '../../api';
import { fallbackGroups } from './diagramGroups';

// Lanes and groups as declared, or groups derived from the files when the map has none
// (diagramGroups.ts).
export function resolveLanes(d: Diagram): {
  layers: DiagramLayer[];
  groups: DiagramGroup[];
  nodes: DiagramNode[];
} {
  const { layers } = d;
  const declared = new Set(layers.map((l) => l.id));
  const groups = d.groups.filter((g) => declared.has(g.layer));
  const groupLayer = new Map(groups.map((g) => [g.id, g.layer]));
  const nodes = d.nodes.map((n) => {
    const { group, ...rest } = n;
    return {
      ...rest,
      ...(group !== undefined && groupLayer.get(group) === n.layer && { group }),
    };
  });
  if (groups.length === 0) return { layers, ...fallbackGroups(nodes, d.edges) };
  return { layers, groups: validParents(groups), nodes };
}

// A group's parent (#35) counts only if it is a group in the same lane and not part of a cycle.
function validParents(groups: DiagramGroup[]): DiagramGroup[] {
  const layer = new Map(groups.map((g) => [g.id, g.layer]));
  const parent = new Map<string, string>();
  for (const g of groups)
    if (g.parent !== undefined && layer.get(g.parent) === g.layer) parent.set(g.id, g.parent);
  const cyclic = (id: string) => {
    const seen = new Set<string>();
    for (let p: string | undefined = id; p !== undefined; p = parent.get(p)) {
      if (seen.has(p)) return true;
      seen.add(p);
    }
    return false;
  };
  return groups.map(({ parent: _parent, ...g }) => {
    const p = parent.get(g.id);
    return p === undefined || cyclic(g.id) ? g : { ...g, parent: p };
  });
}
