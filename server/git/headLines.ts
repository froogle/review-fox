import { isJsonObject } from '../infra/json';
import { type DiffRange, isSafeRepoPath } from './diff';

const isCanonicalPath = (path: string) =>
  isSafeRepoPath(path) && path.split('/').every((s) => s !== '' && s !== '.');

const NO_LINE_MATCHED = 1;
const UNKNOWN_OPTION = 129;
const SHA1_EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const SHA256_EMPTY_TREE = '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321';

const emptyTreeLike = (sha: string) =>
  sha.length === SHA1_EMPTY_TREE.length ? SHA1_EMPTY_TREE : SHA256_EMPTY_TREE;

const exitCode = (e: unknown) => (isJsonObject(e) ? e['code'] : undefined);

async function grepLineCounts(range: DiffRange, args: string[]): Promise<string> {
  try {
    return (await range.exec('git', args, { cwd: range.cwd })).stdout;
  } catch (e) {
    if (exitCode(e) === NO_LINE_MATCHED) return '';
    throw e;
  }
}

async function countLinesAtHead(range: DiffRange, paths: string[]): Promise<Map<string, number>> {
  if (paths.length === 0) return new Map();
  const grep = [
    '--literal-pathspecs',
    'grep',
    '--no-color',
    '-I',
    '-c',
    '-z',
    '',
    range.headSha,
    '--',
    ...paths,
  ];
  const stdout = await grepLineCounts(range, [
    `--attr-source=${emptyTreeLike(range.headSha)}`,
    ...grep,
  ]).catch((e: unknown) => {
    if (exitCode(e) === UNKNOWN_OPTION) return grepLineCounts(range, grep);
    throw e;
  });
  const prefix = `${range.headSha}:`;
  const fields = stdout.split(/\0(\d+)\n/);
  const counts = new Map<string, number>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    counts.set((fields[i] ?? '').slice(prefix.length), Number(fields[i + 1]));
  }
  return counts;
}

export async function keepHeadLines<T extends { line: number }>(
  range: DiffRange,
  items: T[],
  pathOf: (item: T) => string,
): Promise<T[]> {
  const lines = await countLinesAtHead(
    range,
    [...new Set(items.map(pathOf))].filter(isCanonicalPath),
  );
  return items.filter((s) => s.line >= 1 && s.line <= (lines.get(pathOf(s)) ?? 0));
}
