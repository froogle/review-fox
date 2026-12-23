import { type DiffRange, isSafeRepoPath, lineCount, readHeadFile } from './diff';

const isCanonicalPath = (path: string) =>
  isSafeRepoPath(path) && path.split('/').every((s) => s !== '' && s !== '.');

export async function keepHeadLines<T extends { line: number }>(
  range: DiffRange,
  items: T[],
  pathOf: (item: T) => string,
): Promise<T[]> {
  const paths = [...new Set(items.map(pathOf))].filter(isCanonicalPath);
  const lines = new Map(
    await Promise.all(
      paths.map(async (path) => {
        const content = (await readHeadFile(range, path))?.content;
        return [path, typeof content === 'string' ? lineCount(content) : 0] as const;
      }),
    ),
  );
  return items.filter((s) => s.line >= 1 && s.line <= (lines.get(pathOf(s)) ?? 0));
}
