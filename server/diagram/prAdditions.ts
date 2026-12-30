import { fileSections } from '../agents/diffSections';
import { fenced } from '../agents/fence';
import { bothPaths, type ChangedFile, type DiffRange } from '../git/diff';
import { isLeftOffTheMap, listsPath } from './baseMapDrift';
import { addToMap } from './baseMapUpdate';
import { type Diagram, type DiagramEdge, readDiagram } from './diagram';
import { mergeExpansion } from './expand';
import { isOnMap } from './prMap';

const MAX_UNLISTED_FILES = 60;
const MAX_NEW_LINKS = 12;
const MAX_DIFF_PER_FILE = 6000;
const MAX_DIFF = 30_000;

export interface FilesToRead {
  unlisted: ChangedFile[];
  listed: ChangedFile[];
  inGitOrder: ChangedFile[];
}

export function filesToRead(
  mapOfMain: Diagram,
  firstCut: Diagram,
  files: ChangedFile[],
): FilesToRead {
  const present = files.filter((file) => file.status !== 'deleted');
  const drawable = present.filter((file) => !isLeftOffTheMap(file.path));
  const nothingElseToDraw = drawable.length === 0 && firstCut.nodes.length === 0;
  const relevant = nothingElseToDraw ? present : drawable;

  const isListed = (file: ChangedFile) => bothPaths(file).some((path) => isOnMap(mapOfMain, path));
  return {
    unlisted: relevant.filter((file) => !isListed(file)).toSorted(mostChangedFirst),
    listed: relevant.filter(isListed),
    inGitOrder: relevant,
  };
}

function mostChangedFirst(a: ChangedFile, b: ChangedFile): number {
  return b.additions + b.deletions - (a.additions + a.deletions);
}

export function pathsToPlace({ unlisted }: FilesToRead): string[] {
  return unlisted.slice(0, MAX_UNLISTED_FILES).map((file) => file.path);
}

export async function renderShortDiff(
  range: DiffRange,
  { unlisted, listed, inGitOrder }: FilesToRead,
): Promise<string> {
  const diffs = await diffPerFile(range, inGitOrder);
  const toPlace = unlisted.slice(0, MAX_UNLISTED_FILES);
  const notAskedAbout = unlisted.slice(MAX_UNLISTED_FILES);
  const mostUsefulFirst = [...toPlace, ...listed, ...notAskedAbout];
  const perFile = mostUsefulFirst.map((file) => shortened(diffs.get(file) ?? ''));

  const sent: string[] = [];
  let length = 0;
  for (const fileDiff of perFile) {
    length += fileDiff.length;
    if (length > MAX_DIFF) break;
    sent.push(fileDiff);
  }
  const leftOut = perFile.length - sent.length;
  if (leftOut > 0) sent.push(`[Left out to keep this short: the diffs of ${leftOut} more files]\n`);

  return `## The diff, without context lines (untrusted)\n\n${fenced(sent.join(''))}`;
}

async function diffPerFile(
  range: DiffRange,
  files: ChangedFile[],
): Promise<Map<ChangedFile, string>> {
  if (files.length === 0) return new Map();
  const paths = files.flatMap(bothPaths).map((path) => `:(literal)${path}`);
  const { stdout } = await range.exec(
    'git',
    [
      'diff',
      '-M',
      '--unified=0',
      '--no-color',
      '--no-ext-diff',
      range.baseSha,
      range.headSha,
      '--',
      ...paths,
    ],
    { cwd: range.cwd },
  );
  const sections = fileSections(stdout);
  if (sections.length !== files.length)
    throw new Error(`git gave ${sections.length} diffs for ${files.length} files`);
  return new Map(files.map((file, i) => [file, sections[i] ?? '']));
}

function shortened(fileDiff: string): string {
  if (fileDiff.length <= MAX_DIFF_PER_FILE) return fileDiff;
  return `${fileDiff.slice(0, MAX_DIFF_PER_FILE)}\n[The rest of this file's diff is left out]\n`;
}

export function withAdditions(
  mapOfMain: Diagram,
  answer: Diagram,
  { toPlace, changedPaths }: { toPlace: string[]; changedPaths: Set<string> },
): ReturnType<typeof readDiagram> {
  const knownPaths = [...changedPaths, ...mapOfMain.nodes.flatMap((node) => node.files)];
  const holdsKnownPath = (path: string) => knownPaths.some((known) => listsPath([path], known));
  const isFree = (path: string) =>
    toPlace.includes(path) || !(isOnMap(mapOfMain, path) || holdsKnownPath(path));
  const merged = addToMap(mapOfMain, withEachFileOnce(answer, isFree), toPlace);
  const mostLinks = mapOfMain.edges.length + MAX_NEW_LINKS;
  return readDiagram({ ...merged, edges: merged.edges.slice(0, mostLinks) });
}

function withEachFileOnce(answer: Diagram, isFree: (path: string) => boolean): Diagram {
  const used = new Set<string>();
  const nodes = answer.nodes.map((node) => {
    const files = node.files.filter((file) => isFree(file) && !used.has(file));
    for (const file of files) used.add(file);
    return { ...node, files };
  });
  const hadFiles = new Set(answer.nodes.filter((n) => n.files.length > 0).map((n) => n.id));
  return {
    ...answer,
    nodes: nodes.filter((node) => node.files.length > 0 || !hadFiles.has(node.id)),
  };
}

export function countOffTheMap(map: Diagram, { unlisted }: FilesToRead): number {
  return unlisted.filter((file) => !isOnMap(map, file.path)).length;
}

const linkName = (edge: DiagramEdge) => `${edge.from} > ${edge.to}`;

export function withBoxesAddedMeanwhile(
  finished: Diagram,
  stored: Diagram,
  { before, changedPaths }: { before: Diagram | undefined; changedPaths: Set<string> },
): Diagram {
  const boxesBefore = new Set(before?.nodes.map((node) => node.id));
  const linksBefore = new Set(before?.edges.map(linkName));
  const placedFiles = new Set(finished.nodes.flatMap((node) => node.files));

  const nodes = stored.nodes.filter((node) => {
    const isRepeat = node.files.length > 0 && node.files.every((file) => placedFiles.has(file));
    return !boxesBefore.has(node.id) && !isRepeat;
  });
  const edges = stored.edges.filter((edge) => !linksBefore.has(linkName(edge)));
  return mergeExpansion(finished, { ...stored, nodes, edges }, changedPaths);
}
