import type { ChangedPath } from '../git/diff';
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
  const pathsBefore = changedPaths.map((change) => change.oldPath ?? change.path);
  const drifted = graph.nodes.filter((node) =>
    pathsBefore.some((path) => listsPath(node.files, path)),
  );

  const listedFiles = graph.nodes.flatMap((node) => node.files);
  const newFiles = changedPaths
    .filter((change) => change.status === 'added')
    .map((change) => change.path)
    .filter((path) => !listsPath(listedFiles, path) && !isLeftOffTheMap(path));

  return { graph, drift: { components: drifted.map((node) => node.id), newFiles } };
}

function listsPath(filesAndFolders: string[], path: string): boolean {
  return filesAndFolders.some((listed) => {
    const folder = listed.endsWith('/') ? listed : `${listed}/`;
    return path === listed || path.startsWith(folder);
  });
}

function isLeftOffTheMap(path: string): boolean {
  return LEFT_OFF_THE_MAP.some((pattern) => pattern.test(path));
}
