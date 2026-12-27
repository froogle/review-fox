import '../styles/index.css';
import '../styles/themes.css';

import { createRoot } from 'react-dom/client';

import { parseApiJson } from '../api';
import { SessionView } from '../session/SessionView';
import { aChangedFile, aDraft, aRepoPrs, aRun, aSession } from '../testing/builders';

const FILE = 'src/checkout/summary.ts';
const LINES = 60;
const text = (name: string) =>
  Array.from({ length: LINES }, (_, i) => `export const ${name}${i + 1} = ${i + 1};`).join('\n');

const session = aSession({ prNumber: 90, title: 'Show the cheapest delivery option first' });

const drafts = [
  aDraft({
    id: 1,
    file: FILE,
    line: 20,
    endLine: 22,
    body: '**The rate is read twice**\n\nThese three lines repeat the rate lookup from line 12.',
    anchoredSha: session.headSha,
  }),
  aDraft({
    id: 2,
    severity: 'minor',
    file: FILE,
    line: 40,
    endLine: 40,
    body: '**Name the constant**\n\nThe 40 here is the free delivery threshold.',
    anchoredSha: session.headSha,
  }),
  ...[44, 48, 52].map((line, i) =>
    aDraft({
      id: 3 + i,
      severity: 'nit',
      file: FILE,
      line,
      endLine: line,
      body: `**Spell out the name**\n\nThe \`line${line}\` export could say what it holds.`,
      anchoredSha: session.headSha,
    }),
  ),
];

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
      hunks: [{ oldStart: 18, oldLines: 25, newStart: 18, newLines: 25 }],
    }),
  ],
  '/api/sessions/1/drafts': drafts,
  '/api/sessions/1/review-threads': { threads: [], toAnswer: [], error: null },
  '/api/sessions/1/config': { error: null, reviewerErrors: [], customised: [] },
  '/api/sessions/1/size': { changedLines: 25, threshold: 1000, large: false, excluded: [] },
  '/api/sessions/1/diagram': null,
};

const turn = (role: 'user' | 'assistant', said: string) => ({
  role,
  text: said,
  headSha: session.headSha,
  createdAt: '2026-12-20T10:00:00.000Z',
});

const threads: Record<string, ReturnType<typeof turn>[]> = {
  '2': [
    turn('user', 'Is 40 used anywhere else?'),
    turn('assistant', 'Only here. `FREE_DELIVERY_OVER` would say what it is.'),
  ],
};

const ANSWER = 'No. The **first** lookup is already in `rate`, so line 20 can use it.';

function answerShortlyAfter(key: string, init: RequestInit | undefined): Promise<Response> {
  const thread = (threads[key] ??= []);
  const { message } = parseApiJson<{ message: string }>(
    typeof init?.body === 'string' ? init.body : '{}',
  );
  thread.push(turn('user', message));
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      setTimeout(() => {
        thread.push(turn('assistant', ANSWER));
        c.enqueue(new TextEncoder().encode(`${JSON.stringify({ answer: ANSWER })}\n`));
        c.close();
      }, 400);
    },
  });
  return Promise.resolve(new Response(body, { status: 200 }));
}

// eslint-disable-next-line unicorn/no-global-object-property-assignment -- the page has no server: this stands in for it
window.fetch = (input, init) => {
  const { pathname, searchParams } = new URL(
    input instanceof Request ? input.url : input,
    location.href,
  );
  const chat = /^\/api\/sessions\/1\/drafts\/(\d+)\/chat$/.exec(pathname)?.[1];
  if (chat !== undefined && init?.method === 'POST') return answerShortlyAfter(chat, init);
  if (chat !== undefined)
    return Promise.resolve(Response.json({ turns: threads[chat] ?? [], headSha: session.headSha }));
  if (pathname === '/api/sessions/1/diff')
    return Promise.resolve(
      Response.json({
        path: searchParams.get('path') ?? '',
        oldPath: null,
        base: text('old'),
        head: text('line'),
        binary: false,
      }),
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
    const runs = [aRun({ id: 5, status: 'done' })];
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
