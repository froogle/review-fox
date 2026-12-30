import { fenced } from '../agents/fence';
import { bothPaths, type ChangedFile, type DiffRange } from '../git/diff';
import { isLeftOffTheMap } from './baseMapDrift';
import { addToMap } from './baseMapUpdate';
import { type Diagram, readDiagram } from './diagram';
import { mergeExpansion } from './expand';
import { isOnMap } from './prMap';

const MAX_UNLISTED_FILES = 60;
const MAX_NEW_LINKS = 12;
const MAX_DIFF_PER_FILE = 6000;
const MAX_DIFF = 30_000;

export interface FilesToRead {
  unlisted: ChangedFile[];
  listed: ChangedFile[];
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
  { unlisted, listed }: FilesToRead,
): Promise<string> {
  const [ofUnlisted, ofListed] = await Promise.all([
    diffPerFile(range, unlisted),
    diffPerFile(range, listed),
  ]);
  const perFile = [...ofUnlisted, ...ofListed].map(shortened);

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

async function diffPerFile(range: DiffRange, files: ChangedFile[]): Promise<string[]> {
  if (files.length === 0) return [];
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
  return stdout.split(/(?<=\n)(?=diff --git )/);
}

function shortened(fileDiff: string): string {
  if (fileDiff.length <= MAX_DIFF_PER_FILE) return fileDiff;
  return `${fileDiff.slice(0, MAX_DIFF_PER_FILE)}\n[The rest of this file's diff is left out]\n`;
}

export function withAdditions(
  mapOfMain: Diagram,
  answer: Diagram,
  toPlace: string[],
): ReturnType<typeof readDiagram> {
  const merged = addToMap(mapOfMain, answer, toPlace);
  const mostLinks = mapOfMain.edges.length + MAX_NEW_LINKS;
  return readDiagram({ ...merged, edges: merged.edges.slice(0, mostLinks) });
}

export function countOffTheMap(map: Diagram, { unlisted }: FilesToRead): number {
  return unlisted.filter((file) => !isOnMap(map, file.path)).length;
}

export function withBoxesAddedMeanwhile(
  finished: Diagram,
  stored: Diagram,
  changedPaths: Set<string>,
): Diagram {
  const placedFiles = new Set(finished.nodes.flatMap((node) => node.files));
  const addedMeanwhile = stored.nodes.filter((node) => {
    const isRepeat = node.files.length > 0 && node.files.every((file) => placedFiles.has(file));
    return !isRepeat;
  });
  return mergeExpansion(finished, { ...stored, nodes: addedMeanwhile }, changedPaths);
}
