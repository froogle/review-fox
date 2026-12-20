import { readFileSync } from 'node:fs';

import tseslint from 'typescript-eslint';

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

export const childrenOf = (node, visitorKeys) =>
  (visitorKeys[node.type] ?? [])
    .flatMap((key) => [node[key]].flat())
    .filter((child) => typeof child?.type === 'string');
