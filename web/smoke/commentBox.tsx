import '../styles/index.css';
import '../styles/themes.css';

import { createRoot } from 'react-dom/client';

import type { Draft } from '../api';
import { SessionView } from '../session/SessionView';
import { aChangedFile, aDraft, aRepoPrs, aRun, aSession } from '../testing/builders';

const FILE = 'src/checkout/summary.ts';
const LINES = 80;
const LONG_LINE = 31;
const WRAPPED_ROW = 83;
const LONG_TEXT = 'xxxxxxx '.repeat(WRAPPED_ROW).slice(0, 3 * WRAPPED_ROW - "'';".length);
const EDGE_LINE = 30;
const EDGE_ROOM = 2;
const longText = (name: string, n: number, length: number) => {
  const start = `export const ${name}${n} = '`;
  return `${start}${'y'.repeat(length - start.length - "';".length)}';`;
};
const lineText = (name: string, n: number) => {
  if (n === LONG_LINE) return `export const ${name}${n} = '${LONG_TEXT}';`;
  if (n === EDGE_LINE) return longText(name, n, WRAPPED_ROW - EDGE_ROOM);
  return `export const ${name}${n} = ${n};`;
};
const CHANGED = { first: 18, last: 30 };
const text = (changedName: string) =>
  Array.from({ length: LINES }, (_, i) =>
    lineText(i + 1 >= CHANGED.first && i + 1 <= CHANGED.last ? changedName : 'line', i + 1),
  ).join('\n');

const session = aSession({ prNumber: 90, title: 'Show the cheapest delivery option first' });

const drafted = aDraft({
  id: 1,
  origin: 'user',
  agentRunId: null,
  agentKey: null,
  agentName: null,
  severity: null,
  state: 'accepted',
  yours: true,
  file: FILE,
  line: 40,
  endLine: 42,
  body: 'These three lines repeat the rate lookup.',
  anchoredSha: session.headSha,
});

const replies: Record<string, unknown> = {
  '/api/settings': {
    theme: new URLSearchParams(location.search).get('theme') ?? 'navy',
    fontScale: 1,
    roots: [],
    scanDepth: 2,
    checkForUpdates: false,
    version: '0.0.0',
  },
  '/api/runner': { fallback: null },
  '/api/repo-prs': aRepoPrs(),
  '/api/sessions/1/files': [
    aChangedFile({
      path: FILE,
      hunks: [{ oldStart: 18, oldLines: 13, newStart: 18, newLines: 13 }],
    }),
  ],
  '/api/sessions/1/drafts': [drafted],
  '/api/sessions/1/review-threads': { threads: [], toAnswer: [], error: null },
  '/api/sessions/1/config': { error: null, reviewerErrors: [], customised: [] },
  '/api/sessions/1/size': { changedLines: 13, threshold: 1000, large: false, excluded: [] },
  '/api/sessions/1/diagram': null,
};

async function added(init: RequestInit | undefined) {
  const sent: unknown = await new Response(init?.body).json();
  return Response.json(Object.assign<Draft, unknown>({ ...drafted, id: 2 }, sent));
}

// eslint-disable-next-line unicorn/no-global-object-property-assignment -- the page has no server: this stands in for it
window.fetch = (input, init) => {
  const { pathname, searchParams } = new URL(
    input instanceof Request ? input.url : input,
    location.href,
  );
  if (pathname === '/api/sessions/1/drafts' && init?.method === 'POST') return added(init);
  const path = searchParams.get('path') ?? '';
  if (pathname === '/api/sessions/1/diff')
    return Promise.resolve(
      Response.json({ path, oldPath: null, base: text('old'), head: text('line'), binary: false }),
    );
  const reply = replies[pathname];
  return Promise.resolve(
    reply === undefined
      ? Response.json({ error: 'Not in the smoke page' }, { status: 404 })
      : Response.json(reply),
  );
};

class DoneRuns extends EventTarget {
  constructor() {
    super();
    const runs = [aRun({ id: 1, status: 'done' })];
    setTimeout(
      () => this.dispatchEvent(new MessageEvent('runs', { data: JSON.stringify(runs) })),
      0,
    );
  }
  close() {
    return undefined;
  }
}

Object.assign(window, { EventSource: DoneRuns });

localStorage.clear();
const root = document.querySelector('#root');
if (!root) throw new Error('the harness page has no #root element');
createRoot(root).render(
  <SessionView
    session={session}
    settings={null}
    onLeave={() => undefined}
    onClosed={() => undefined}
    onSession={() => undefined}
  />,
);
