import { bothPaths, type ChangedPath } from '../git/diff';
import { dropCallSitesIn } from './callSites';
import type { Diagram } from './diagram';

export interface BaseMapDrift {
  components: string[];
  newFiles: string[];
}

const LEFT_OFF_THE_MAP = [
  /(^|\/)(tests?|__tests__|specs?|e2e|fixtures|__snapshots__)\//,
  /[._](test|spec)\.[^/]+$/,
  /^docs?\//,
  /\.(md|mdx|txt)$/,
  /\.config\.[^/]+$/,
  /\.(json|ya?ml|toml|ini|cfg|lock)$/,
  /\.(svg|png|jpe?g|gif|webp|ico)$/,
  /(^|\/)\.[^/]+/,
];

export function carryForward(
  graph: Diagram,
  changedPaths: ChangedPath[],
): { graph: Diagram; drift: BaseMapDrift } {
  const tidied = tidyMap(graph, changedPaths);

  const pathsBefore = changedPaths.map((change) => change.oldPath ?? change.path);
  const keptIds = new Set(tidied.nodes.map((node) => node.id));
  const drifted = graph.nodes.filter(
    (node) => keptIds.has(node.id) && pathsBefore.some((path) => listsPath(node.files, path)),
  );

  const listedFiles = tidied.nodes.flatMap((node) => node.files);
  const newFiles = changedPaths
    .filter((change) => change.status === 'added')
    .map((change) => change.path)
    .filter((path) => !listsPath(listedFiles, path) && !isLeftOffTheMap(path));

  return { graph: tidied, drift: { components: drifted.map((node) => node.id), newFiles } };
}

function tidyMap(graph: Diagram, changedPaths: ChangedPath[]): Diagram {
  const deleted = new Set(
    changedPaths.filter((change) => change.status === 'deleted').map((change) => change.path),
  );
  const newPaths = new Map(changedPaths.map((change) => [change.oldPath, change.path]));

  const lostAllFiles = new Set(
    graph.nodes
      .filter((node) => node.files.length > 0)
      .filter((node) => filesAfter(node.files, deleted, newPaths).length === 0)
      .map((node) => node.id),
  );
  const nodes = graph.nodes
    .filter((node) => !lostAllFiles.has(node.id))
    .map((node) => ({ ...node, files: filesAfter(node.files, deleted, newPaths) }));

  const changedFiles = new Set(changedPaths.flatMap(bothPaths));
  const edges = dropCallSitesIn(graph, changedFiles).edges.filter(
    (edge) => !lostAllFiles.has(edge.from) && !lostAllFiles.has(edge.to),
  );

  return { ...graph, nodes, edges };
}

function filesAfter(
  files: string[],
  deleted: Set<string>,
  newPaths: Map<string | null, string>,
): string[] {
  return files.filter((file) => !deleted.has(file)).map((file) => newPaths.get(file) ?? file);
}

export function listsPath(filesAndFolders: string[], path: string): boolean {
  return filesAndFolders.some((listed) => {
    const folder = listed.endsWith('/') ? listed : `${listed}/`;
    return path === listed || path.startsWith(folder);
  });
}

export function isLeftOffTheMap(path: string): boolean {
  return LEFT_OFF_THE_MAP.some((pattern) => pattern.test(path));
}
