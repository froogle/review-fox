import { readFileSync } from 'node:fs';

import tseslint from 'typescript-eslint';

export const CHECKED_FILE = /^(server|web|shared|scripts)\/.+\.(ts|tsx|js|mjs|cjs)$/;

export const TOOL_DIRECTIVE =
  /^\s*(eslint-disable|eslint-enable|@ts-expect-error|prettier-ignore|jscpd:ignore-(start|end)|[cv]8 ignore|istanbul ignore|@vite-ignore|\/\s*<reference\s)/;

export const FIX = [
  'Delete this comment.',
  'If the code needs the comment to be understood, refactor the code instead so it explains itself:',
  'give variables and functions clearer names, extract a well-named function or constant, or split the step out.',
  'Do not reword, move or shorten the comment to keep it.',
  'Only tool directives may stay (eslint-disable/enable with "-- reason", @ts-expect-error with a description, prettier-ignore).',
].join(' ');

export const parse = (file) =>
  tseslint.parser.parseForESLint(readFileSync(file, 'utf8'), {
    jsx: file.endsWith('.tsx'),
    comment: true,
    tokens: true,
    loc: true,
    range: true,
  });

export const touchesChangedLine = (node, changedLines) => {
  for (let line = node.loc.start.line; line <= node.loc.end.line; line += 1) {
    if (changedLines.has(line)) return true;
  }
  return false;
};

export const noComments = (changes) =>
  changes
    .filter(({ file }) => CHECKED_FILE.test(file))
    .flatMap(({ file, lines }) =>
      parse(file)
        .ast.comments.filter((comment) => !TOOL_DIRECTIVE.test(comment.value))
        .filter((comment) => touchesChangedLine(comment, lines))
        .map((comment) => ({
          file,
          line: comment.loc.start.line,
          problem: 'comment in code (comments are not allowed)',
          fix: FIX,
        })),
    );
