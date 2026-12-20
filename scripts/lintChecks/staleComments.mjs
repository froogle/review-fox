import { readFileSync } from 'node:fs';

import { CHECKED_FILE, FIX, parse, TOOL_DIRECTIVE, touchesChangedLine } from './noComments.mjs';

const blocksOf = (comments, text) => {
  const blocks = [];
  for (const comment of comments) {
    const block = blocks.at(-1);
    const gap = block ? text.slice(block.at(-1).range[1], comment.range[0]) : '';
    if (block && gap.trim() === '') block.push(comment);
    else blocks.push([comment]);
  }
  return blocks;
};

const outermostNodeAt = ({ ast, visitorKeys }, start) => {
  const visit = (node) => {
    if (node.range[0] > start || node.range[1] <= start) return undefined;
    if (node.range[0] === start && node.type !== 'Program') return node;
    const children = (visitorKeys[node.type] ?? [])
      .flatMap((key) => [node[key]].flat())
      .filter((child) => typeof child?.type === 'string');
    for (const child of children) {
      const found = visit(child);
      if (found) return found;
    }
    return undefined;
  };
  return visit(ast);
};

const describedCode = (parsed, block) => {
  const end = block.at(-1).range[1];
  const next = parsed.ast.tokens.find((token) => token.range[0] >= end);
  return next && outermostNodeAt(parsed, next.range[0]);
};

const staleBlocksIn = (file, lines) => {
  const parsed = parse(file);
  const comments = parsed.ast.comments.filter((comment) => !TOOL_DIRECTIVE.test(comment.value));
  return blocksOf(comments, readFileSync(file, 'utf8'))
    .filter((block) => block.every((comment) => !touchesChangedLine(comment, lines)))
    .map((block) => ({ block, code: describedCode(parsed, block) }))
    .filter(({ code }) => code && touchesChangedLine(code, lines));
};

export const staleComments = (changes) =>
  changes
    .filter(({ file }) => CHECKED_FILE.test(file))
    .flatMap(({ file, lines }) =>
      staleBlocksIn(file, lines).map(({ block, code }) => ({
        file,
        line: block[0].loc.start.line,
        problem: `comment above code that changed since the base (the code starting at line ${String(code.loc.start.line)}), so it may no longer be true (comments are not allowed)`,
        fix: FIX,
      })),
    );
