import { CHECKED_FILE, parse, touchesChangedLine } from './noComments.mjs';

const FIX = [
  'Do not swallow the error silently (docs/engineering/ENGINEERING_STANDARDS.md "Errors").',
  'Either handle it: use the error (show it to the user, fail the run, or rethrow it, keeping it as `cause` when wrapping);',
  'or, when ignoring the failure is intended, say so through a name:',
  'call a well-named function from the catch, such as `.catch(ignoreFailure)` (see server/agents/hcTerminal.ts), or one whose name says why the failure does not matter.',
  'A comment does not count, and neither does an empty body, a bare `return;`, `return undefined;` or `return null;`.',
].join(' ');

const isNothing = (node) =>
  node === null ||
  (node.type === 'Identifier' && node.name === 'undefined') ||
  (node.type === 'Literal' && node.raw === 'null');

const saysNothing = (body) => {
  if (body.type !== 'BlockStatement') return isNothing(body);
  if (body.body.length === 0) return true;
  const [only] = body.body;
  return body.body.length === 1 && only.type === 'ReturnStatement' && isNothing(only.argument);
};

const INLINE_FUNCTION = new Set(['ArrowFunctionExpression', 'FunctionExpression']);

const silentHandler = (node) => {
  if (node.type === 'CatchClause') return saysNothing(node.body) ? node : undefined;
  if (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    node.callee.property.type === 'Identifier' &&
    node.callee.property.name === 'catch' &&
    INLINE_FUNCTION.has(node.arguments[0]?.type) &&
    saysNothing(node.arguments[0].body)
  ) {
    return node.arguments[0];
  }
  return undefined;
};

const silentHandlersIn = ({ ast, visitorKeys }) => {
  const found = [];
  const visit = (node) => {
    const handler = silentHandler(node);
    if (handler) found.push(handler);
    const children = (visitorKeys[node.type] ?? []).flatMap((key) => [node[key]].flat());
    for (const child of children) {
      if (typeof child?.type === 'string') visit(child);
    }
  };
  visit(ast);
  return found;
};

export const silentCatches = (changes) =>
  changes
    .filter(({ file }) => CHECKED_FILE.test(file))
    .flatMap(({ file, lines }) =>
      silentHandlersIn(parse(file))
        .filter((handler) => touchesChangedLine(handler, lines))
        .map((handler) => ({
          file,
          line: handler.loc.start.line,
          problem:
            'catch swallows the error silently: it neither uses the error nor names the decision to ignore it',
          fix: FIX,
        })),
    );
