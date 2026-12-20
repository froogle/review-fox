import { parse, touchesChangedLine } from './noComments.mjs';

const WEB_TEST_FILE = /^web\/.+\.test\.(ts|tsx)$/;

const SCANS = new Set([
  'filter',
  'find',
  'findLast',
  'findIndex',
  'findLastIndex',
  'some',
  'every',
  'map',
  'flatMap',
  'forEach',
  'reduce',
]);

const FIX = [
  'Find the calls with `callsTo(fetchMock, url, method)` from web/testing/fetchCalls.ts instead of scanning `.mock.calls` by hand:',
  'it returns the calls to exactly that URL with that method (method defaults to POST; pass "GET", "PATCH" and so on otherwise).',
  'Use `.length`, `[0]` or `.at(-1)` on its result, and `sentJson(call)` from the same file to read the JSON a call sent.',
  "Import them with `import { callsTo, sentJson } from '../testing/fetchCalls';` (adjust the relative path).",
  'If the test needs a match callsTo cannot express (a URL prefix, any method), add that option to callsTo in web/testing/fetchCalls.ts and use it, rather than scanning by hand in the test.',
].join(' ');

const name = (node) => (node.type === 'Identifier' ? node.name : undefined);

const isMockCalls = (node) =>
  node?.type === 'MemberExpression' &&
  name(node.property) === 'calls' &&
  node.object.type === 'MemberExpression' &&
  name(node.object.property) === 'mock';

const isScanOfMockCalls = (node) =>
  node.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  SCANS.has(name(node.callee.property)) &&
  isMockCalls(node.callee.object);

const nodesIn = ({ ast, visitorKeys }) => {
  const found = [];
  const visit = (node) => {
    found.push(node);
    const children = (visitorKeys[node.type] ?? [])
      .flatMap((key) => [node[key]].flat())
      .filter((child) => typeof child?.type === 'string');
    for (const child of children) visit(child);
  };
  visit(ast);
  return found;
};

export const fetchCallsByHand = (changes) =>
  changes
    .filter(({ file }) => WEB_TEST_FILE.test(file))
    .flatMap(({ file, lines }) =>
      nodesIn(parse(file))
        .filter(isScanOfMockCalls)
        .map((call) => call.callee.object)
        .filter((mockCalls) => touchesChangedLine(mockCalls, lines))
        .map((mockCalls) => ({
          file,
          line: mockCalls.loc.start.line,
          problem:
            "a web test scans a mock's `.mock.calls` by hand to find the requests a stubbed fetch got",
          fix: FIX,
        })),
    );
