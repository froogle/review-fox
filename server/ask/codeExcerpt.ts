const CONTEXT_LINES = 30;

const numbered = (lines: string[], first: number) =>
  lines.map((l, i) => `${first + i}\t${l}`).join('\n');

export function codeExcerpt(
  content: string,
  { line, endLine }: { line: number; endLine: number },
): string {
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const from = Math.max(1, line - CONTEXT_LINES);
  const to = Math.min(lines.length, endLine + CONTEXT_LINES);
  return `### Selected lines ${line}-${endLine} (line number, tab, code)
${numbered(lines.slice(line - 1, endLine), line)}

### Surrounding code, lines ${from}-${to}
${numbered(lines.slice(from - 1, to), from)}`;
}
