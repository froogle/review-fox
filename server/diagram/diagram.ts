import { outputReader } from '../agents/agentOutput';
import type { AgentSpec } from '../agents/runner';
import {
  isArrayOf,
  isBoolean,
  isInteger,
  isNumber,
  isObjectOf,
  isOneOf,
  isOptional,
  isString,
} from '../infra/json';

// The map contract (spec §7): the diagram the Cartographer, the base map and an expansion return,
// its JSON Schema, and the typed guard and checks that read it.

const NODE_KINDS = ['ui', 'controller', 'service', 'model', 'db', 'external'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export interface DiagramNode {
  id: string;
  label: string;
  kind: NodeKind; // picks the icon
  layer: string; // the architectural lane it sits in (#23)
  group?: string; // a feature group inside that lane
  files: string[];
  changed: boolean;
}

// An architectural layer (lane), discovered from the project. `layers` is ordered from the
// user-facing side to persistence/external.
export interface DiagramLayer {
  id: string;
  label: string;
}

// A feature group (e.g. "Orders page") inside one layer, optionally inside a broader group of the
// same layer (#35: "Storefront" > "Order show page" > its components).
export interface DiagramGroup {
  id: string;
  label: string;
  layer: string;
  parent?: string;
}

export interface CallSite {
  file: string;
  line: number;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
  why?: string; // one short sentence: why the caller depends on the callee (#28)
  sites?: CallSite[];
}

export const MAP_VERSION = 4;

export const mapIsStale = (graph: Diagram): boolean => (graph.version ?? 1) < MAP_VERSION;

export interface Diagram {
  version?: number; // set when stored, not by the agent
  updates?: number;
  layers: DiagramLayer[];
  groups: DiagramGroup[];
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

export interface BaseMap {
  baseSha: string;
  createdAt: string;
  graph: Diagram;
}

export const diagramSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['layers', 'groups', 'nodes', 'edges'],
  properties: {
    layers: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label'],
        properties: {
          id: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
        },
      },
    },
    groups: {
      type: 'array',
      maxItems: 30,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'layer'],
        properties: {
          id: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
          layer: { type: 'string', minLength: 1 },
          parent: { type: 'string', minLength: 1 },
        },
      },
    },
    nodes: {
      type: 'array',
      maxItems: 60,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'kind', 'layer', 'files', 'changed'],
        properties: {
          id: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
          kind: { enum: NODE_KINDS },
          layer: { type: 'string', minLength: 1 },
          group: { type: 'string', minLength: 1 },
          files: { type: 'array', items: { type: 'string' } },
          changed: { type: 'boolean' },
        },
      },
    },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['from', 'to'],
        properties: {
          from: { type: 'string' },
          to: { type: 'string' },
          label: { type: 'string' },
          why: { type: 'string', maxLength: 240 },
          sites: {
            type: 'array',
            maxItems: 3,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['file', 'line'],
              properties: {
                file: { type: 'string', minLength: 1 },
                line: { type: 'integer', minimum: 1 },
              },
            },
          },
        },
      },
    },
  },
} as const;

// The type diagramSchema describes, as a guard.
const isLayer = isObjectOf<DiagramLayer>({ id: isString, label: isString });
const isGroup = isObjectOf<DiagramGroup>({
  id: isString,
  label: isString,
  layer: isString,
  parent: isOptional(isString),
});
const isNode = isObjectOf<DiagramNode>({
  id: isString,
  label: isString,
  kind: isOneOf(NODE_KINDS),
  layer: isString,
  group: isOptional(isString),
  files: isArrayOf(isString),
  changed: isBoolean,
});
const isCallSite = isObjectOf<CallSite>({ file: isString, line: isInteger });
const isEdge = isObjectOf<DiagramEdge>({
  from: isString,
  to: isString,
  label: isOptional(isString),
  why: isOptional(isString),
  sites: isOptional(isArrayOf(isCallSite)),
});
// Also reads a stored map: one stored before layers and groups existed fails it.
export const isDiagram = isObjectOf<Diagram>({
  version: isOptional(isNumber), // never in agent output: the schema has no `version`
  updates: isOptional(isNumber),
  layers: isArrayOf(isLayer),
  groups: isArrayOf(isGroup),
  nodes: isArrayOf(isNode),
  edges: isArrayOf(isEdge),
});

// What JSON Schema can't say about layers and groups: unique ids, every node in a declared
// layer, every group in a declared layer, a grouped node in a declared group, and a group's
// parent a declared group in the same layer with no cycle. An expansion (`partial`) may name a
// parent that is only on the map; mergeExpansion drops it if it isn't there either.
function checkLayers(d: Diagram, partial = false): string | null {
  const layers = new Set<string>();
  for (const l of d.layers) {
    if (layers.has(l.id)) return `duplicate layer id "${l.id}"`;
    layers.add(l.id);
  }
  const groups = new Map<string, string>(); // group id -> its layer
  for (const g of d.groups) {
    if (groups.has(g.id)) return `duplicate group id "${g.id}"`;
    if (!layers.has(g.layer)) return `group "${g.id}" is in an undeclared layer "${g.layer}"`;
    groups.set(g.id, g.layer);
  }
  return checkGroupParents(d.groups, groups, partial) ?? checkNodePlaces(d.nodes, layers, groups);
}

function checkGroupParents(
  groups: DiagramGroup[],
  layerOf: Map<string, string>,
  partial: boolean,
): string | null {
  const parent = new Map<string, string>();
  for (const g of groups) if (g.parent !== undefined) parent.set(g.id, g.parent);
  for (const g of groups) {
    if (g.parent === undefined) continue;
    if (!layerOf.has(g.parent)) {
      if (partial) continue;
      return `group "${g.id}" has an undeclared parent group "${g.parent}"`;
    }
    if (layerOf.get(g.parent) !== g.layer)
      return `parent group "${g.parent}" is in another layer than group "${g.id}"`;
    if (ancestryLoops(g.id, parent)) return `group "${g.id}" is its own ancestor`;
  }
  return null;
}

// Following parents up from `id` comes back to a group already passed.
function ancestryLoops(id: string, parent: Map<string, string>): boolean {
  const seen = new Set([id]);
  for (let p = parent.get(id); p !== undefined; p = parent.get(p)) {
    if (seen.has(p)) return true;
    seen.add(p);
  }
  return false;
}

// Every node in a declared layer, and a grouped node in a declared group (inGroupLayers has
// already put it in that group's layer).
function checkNodePlaces(
  nodes: DiagramNode[],
  layers: Set<string>,
  layerOf: Map<string, string>,
): string | null {
  for (const n of nodes) {
    if (!layers.has(n.layer)) return `node "${n.id}" is in an undeclared layer "${n.layer}"`;
    if (n.group === undefined) continue;
    if (!layerOf.has(n.group)) return `node "${n.id}" is in an undeclared group "${n.group}"`;
  }
  return null;
}

// What JSON Schema can't say: ids are unique, edges join existing nodes, layers/groups add up.
function checkDiagram(d: Diagram): string | null {
  const repeated = repeatedNodeProblem(d.nodes);
  if (repeated !== null) return repeated;
  const ids = new Set(d.nodes.map((n) => n.id));
  const dangling = d.edges.find((e) => !ids.has(e.from) || !ids.has(e.to));
  if (dangling) return `edge ${dangling.from} -> ${dangling.to} refers to a missing node`;
  return checkLayers(d);
}

export function repeatedNodeProblem(nodes: DiagramNode[]): string | null {
  const ids = new Set<string>();
  for (const n of nodes) {
    if (ids.has(n.id)) return `duplicate node id "${n.id}"`;
    ids.add(n.id);
  }
  return null;
}

// A grouped node sits in its group's layer. Agents sometimes give a node the layer its role
// suggests and the group its folder suggests (a service class under app/models/); the group wins.
function inGroupLayers(d: Diagram): Diagram {
  const layerOf = new Map(d.groups.map((g) => [g.id, g.layer]));
  const nodes = d.nodes.map((n) => {
    const layer = n.group === undefined ? undefined : layerOf.get(n.group);
    return layer === undefined ? n : { ...n, layer };
  });
  return { ...d, nodes };
}

const placingNodes =
  (read: AgentSpec<Diagram>['readOutput']): AgentSpec<Diagram>['readOutput'] =>
  (output) =>
    read(isDiagram(output) ? inGroupLayers(output) : output);

function withoutDanglingEdges(d: Diagram): Diagram {
  const ids = new Set(d.nodes.map((n) => n.id));
  return { ...d, edges: d.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) };
}

const droppingDanglingEdges =
  (read: AgentSpec<Diagram>['readOutput']): AgentSpec<Diagram>['readOutput'] =>
  (output) =>
    read(isDiagram(output) ? withoutDanglingEdges(output) : output);

// Reads a whole map an agent returned (the Cartographer's slice, a base map).
export const readDiagram = droppingDanglingEdges(
  placingNodes(outputReader(isDiagram, checkDiagram)),
);

// Reads an expansion: not checkDiagram, since its edges may point at nodes already on the map.
export const readExpansion = placingNodes(outputReader(isDiagram, (d) => checkLayers(d, true)));
