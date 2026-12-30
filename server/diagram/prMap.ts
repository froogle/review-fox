import { groupsAround } from '../../shared/nodeFindings';
import { bothPaths, type ChangedPath } from '../git/diff';
import { listsPath } from './baseMapDrift';
import type { Diagram, DiagramEdge, DiagramNode } from './diagram';

const MAX_COMPONENTS = 25;

export function cutPrMap(
  mapOfMain: Diagram,
  changedFiles: ChangedPath[],
  askedFor: string[] = [],
): Diagram {
  const components = mapOfMain.nodes.map((node) => withChangedFiles(node, mapOfMain, changedFiles));
  const changedIds = new Set(components.filter((node) => node.changed).map((node) => node.id));
  const roomForNeighbours = Math.max(0, MAX_COMPONENTS - changedIds.size);
  const neighbourIds = neighboursByLinks(mapOfMain.edges, changedIds).slice(0, roomForNeighbours);
  const keptIds = new Set([...changedIds, ...neighbourIds, ...askedFor]);
  const idsWithLinks = new Set([...changedIds, ...askedFor]);

  const nodes = components.filter((node) => keptIds.has(node.id));
  const edges = mapOfMain.edges.filter((edge) => {
    const showsLink = idsWithLinks.has(edge.from) || idsWithLinks.has(edge.to);
    return showsLink && keptIds.has(edge.from) && keptIds.has(edge.to);
  });
  return {
    layers: mapOfMain.layers,
    groups: groupsAround(mapOfMain.groups, nodes),
    nodes,
    edges,
  };
}

export function isOnMap(map: Diagram, path: string): boolean {
  return map.nodes.some((node) => listsPath(node.files, path));
}

function withChangedFiles(
  node: DiagramNode,
  mapOfMain: Diagram,
  changedFiles: ChangedPath[],
): DiagramNode {
  const ownChanges = changedFiles.filter((file) =>
    bothPaths(file).some((path) => listsPath(node.files, path)),
  );
  const oldPaths = new Set(ownChanges.map((file) => file.oldPath));
  const keptFiles = node.files.filter((path) => !oldPaths.has(path));
  const isNowElsewhere = (path: string) => isOnMap(mapOfMain, path) && !listsPath(node.files, path);
  const newPaths = ownChanges.map((file) => file.path).filter((path) => !isNowElsewhere(path));
  const files = new Set([...keptFiles, ...newPaths]);
  return { ...node, files: [...files], changed: ownChanges.length > 0 };
}

function neighboursByLinks(edges: DiagramEdge[], changedIds: Set<string>): string[] {
  const linkCounts = new Map<string, number>();
  const count = (id: string) => linkCounts.set(id, (linkCounts.get(id) ?? 0) + 1);
  for (const { from, to } of edges) {
    if (changedIds.has(from) && !changedIds.has(to)) count(to);
    if (changedIds.has(to) && !changedIds.has(from)) count(from);
  }
  return [...linkCounts].toSorted((a, b) => b[1] - a[1]).map(([id]) => id);
}
