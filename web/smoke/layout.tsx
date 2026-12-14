// Harness page for scripts/smoke/layout.mjs: the real session view on a made-up PR, with `fetch`
// and the event stream stubbed, so a headless browser can measure its layout. The query sets the
// text size (`scale`) and the saved panel widths (`rail`, `drafts`). `window.smokeLayout()` uses
// the page and returns what is wrong with its layout (measureLayout.ts).
import '../styles/index.css';
import '../styles/themes.css';

import { createRoot } from 'react-dom/client';

import type {
  AgentRun,
  ChangedFile,
  Diagram,
  DiffSize,
  Draft,
  ReviewThreadList,
  Session,
  SessionConfig,
  SessionDiagram,
} from '../api';
import { SessionView } from '../session/SessionView';
import { SettingsButton, useSettings } from '../settings/Settings';
import { type Expected, layoutProblems, press, waitForSession } from './measureLayout';

const query = new URLSearchParams(location.search);

const LONG_FILE = 'packages/storefront/app/components/checkout/delivery_options_summary.ts';
const FILES = [
  LONG_FILE,
  'packages/storefront/app/components/checkout/delivery_address_form.ts',
  'packages/storefront/app/services/shipping_rates.ts',
];
const HEAD = `export interface Option {
  name: string;
  price: number;
}

// The cheapest option that still arrives in time.
export function cheapest(options: Option[], limit: number): Option | undefined {
  const inTime = options.filter((option) => option.price <= limit);
  return inTime.toSorted((a, b) => a.price - b.price)[0];
}
`;

const session: Session = {
  id: 1,
  kind: 'pr',
  repo: '/code/example-shop',
  prNumber: 128,
  title: 'Show the cheapest delivery option first in the checkout summary',
  baseSha: 'b'.repeat(40),
  headSha: 'a'.repeat(40),
  worktreePath: '/home/reviewer/.review-fox/worktrees/example-shop-128',
  status: 'open',
  createdAt: '2026-01-01T12:00:00.000Z',
  closedAt: null,
  steps: [],
  error: null,
  worktreeOk: true,
  rebase: null,
  baseRef: null,
  prUrl: 'https://github.com/example/example-shop/pull/128',
};

const files = FILES.map((path): ChangedFile => ({
  path,
  oldPath: null,
  status: 'modified',
  additions: 4,
  deletions: 1,
  binary: false,
  hunks: [{ oldStart: 1, oldLines: 7, newStart: 1, newLines: 10 }],
}));

const draft = (id: number, title: string, body: string): Draft => ({
  id,
  sessionId: 1,
  origin: 'agent',
  agentRunId: 2,
  findingId: id,
  severity: 'major',
  agentKey: 'security',
  agentName: 'Security',
  state: 'suggested',
  file: LONG_FILE,
  line: 8,
  endLine: 9,
  body: `**${title}**\n\n${body}`,
  suggestedFix: null,
  anchoredSha: session.headSha,
  onDiff: true,
  stale: false,
  githubCommentId: null,
  duplicateOfDraftId: null,
  duplicateOfThreadId: null,
  followUp: null,
  duplicateOf: null,
  thread: null,
});

const drafts = [
  // Long enough to collapse behind "Show more", with a path that only fits when it can break. First, so that it
  // is the one the smoke check opens in the code view.
  draft(
    1,
    'The delivery options are sorted again on every render',
    `${LONG_FILE.replace('.ts', '_with_collection_points_and_lockers.ts')} sorts them too.

${'The summary sorts the options each time it is drawn, and the form beside it does the same. '.repeat(7)}`,
  ),
  draft(
    2,
    'An empty list of options is not handled',
    `The summary reads the first option (${LONG_FILE}:9) without checking that there is one.

\`\`\`ts
const option = cheapest(options, limit) ?? { name: 'Collect in store', price: 0, estimatedDays: 0 };
\`\`\``,
  ),
  draft(3, 'The price limit is inclusive', 'Other callers treat the limit as exclusive.'),
];

const threads: ReviewThreadList = {
  threads: [
    {
      id: '1',
      nodeId: 'thread-1',
      resolved: false,
      fileLevel: false,
      path: LONG_FILE,
      line: 7,
      startLine: null,
      side: 'RIGHT',
      outdated: false,
      comments: [
        {
          id: '1',
          author: 'reviewer',
          body: 'Should this be a method on the option list?',
          createdAt: '2026-01-01T12:00:00.000Z',
          url: 'https://github.com/example/example-shop/pull/128#discussion_r1',
        },
      ],
    },
  ],
  toAnswer: [],
  error: null,
};

const graph: Diagram = {
  version: 3,
  layers: [
    { id: 'ui', label: 'UI' },
    { id: 'services', label: 'Services' },
  ],
  groups: [],
  nodes: [
    { id: 'summary', label: 'Summary', kind: 'ui', layer: 'ui', files: FILES, changed: true },
    { id: 'rates', label: 'Rates', kind: 'service', layer: 'services', files: [], changed: false },
  ],
  edges: [{ from: 'summary', to: 'rates' }],
};

const run = (id: number, agentKey: string, name: string): AgentRun => ({
  id,
  sessionId: 1,
  agentKey,
  name,
  model: 'sonnet',
  status: 'done',
  step: null,
  verdict: 'clean',
  startedAt: '2026-01-01T12:00:00.000Z',
  finishedAt: '2026-01-01T12:01:00.000Z',
  inputTokens: 12_000,
  freshInputTokens: null,
  cacheReadTokens: null,
  cacheCreationTokens: null,
  numTurns: null,
  outputTokens: 800,
  costUsd: null,
  summary: 'Nothing else stands out.',
  error: null,
  extraInstructions: null,
  findings: [],
  rulesUsed: [],
  rulesSent: [],
});

const replies: Record<string, unknown> = {
  '/api/settings': {
    theme: 'navy',
    fontScale: Number(query.get('scale') ?? 1),
    roots: [],
    scanDepth: 2,
    checkForUpdates: false,
    version: '0.0.0',
  },
  '/api/runner': { fallback: null },
  '/api/sessions/1/files': files,
  '/api/sessions/1/drafts': drafts,
  '/api/sessions/1/review-threads': threads,
  '/api/sessions/1/config': {
    error: null,
    reviewerErrors: [],
    customised: [],
  } satisfies SessionConfig,
  '/api/sessions/1/size': {
    changedLines: 15,
    threshold: 1000,
    large: false,
    excluded: [],
  } satisfies DiffSize,
  '/api/sessions/1/diagram': {
    runId: 1,
    createdAt: '2026-01-01T12:01:00.000Z',
    graph,
    layout: { positions: {}, layers: {}, groups: {} },
    stale: false,
  } satisfies SessionDiagram,
  '/api/sessions/1/diagram/chat': { nodeIds: [] },
};

// eslint-disable-next-line unicorn/no-global-object-property-assignment -- the page has no server: this stands in for it
window.fetch = (input) => {
  const { pathname, searchParams } = new URL(
    input instanceof Request ? input.url : input,
    location.href,
  );
  if (pathname === '/api/sessions/1/diff') {
    const path = searchParams.get('path');
    const base = HEAD.split('\n').slice(0, 7).join('\n');
    return Promise.resolve(Response.json({ path, oldPath: null, base, head: HEAD, binary: false }));
  }
  const reply = replies[pathname];
  return Promise.resolve(
    reply === undefined
      ? Response.json({ error: 'Not in the smoke page' }, { status: 404 })
      : Response.json(reply),
  );
};

// The session's event stream: the snapshot of finished runs, then nothing.
class FinishedRuns extends EventTarget {
  constructor() {
    super();
    const runs = [run(1, 'cartographer', 'Cartographer'), run(2, 'security', 'Security')];
    setTimeout(
      () => this.dispatchEvent(new MessageEvent('runs', { data: JSON.stringify(runs) })),
      0,
    );
  }
  close() {
    // nothing to close
  }
}

declare global {
  interface Window {
    smokeLayout?: (clicks: string[], expected: Expected) => Promise<string[]>;
  }
}

Object.assign(window, {
  EventSource: FinishedRuns,
  // Presses the named controls in turn, then measures.
  smokeLayout: async (clicks: string[], expected: Expected) => {
    try {
      await waitForSession();
      for (const name of clicks) await press(name);
      return layoutProblems(expected);
    } catch (e) {
      return [String(e)];
    }
  },
});

localStorage.clear();
for (const panel of ['rail', 'drafts']) {
  const width = query.get(panel);
  if (width !== null) localStorage.setItem(`review-fox.${panel}Width`, width);
}

const noop = () => {
  // the harness has no other screen to go to
};

function Harness() {
  const settings = useSettings();
  return (
    <SessionView
      session={session}
      settings={<SettingsButton {...settings} onRepos={noop} />}
      onLeave={noop}
      onClosed={noop}
    />
  );
}

const root = document.querySelector('#root');
if (!root) throw new Error('the harness page has no #root element');
createRoot(root).render(<Harness />);
