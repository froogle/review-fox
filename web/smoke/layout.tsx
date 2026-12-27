import '../styles/index.css';
import '../styles/themes.css';
import './measureEditor';

import { createRoot } from 'react-dom/client';

import type {
  AgentRun,
  Diagram,
  DiffSize,
  Draft,
  LocalBases,
  PromptView,
  ReviewThreadList,
  SessionConfig,
  SessionDiagram,
  UpdateStatus,
} from '../api';
import { Home } from '../home/Home';
import { RecreateWorkspace } from '../home/RecreateWorkspace';
import { RepoStart } from '../home/RepoStart';
import { SessionView } from '../session/SessionView';
import { SettingsButton } from '../settings/Settings';
import { useSettings } from '../settings/useSettings';
import { aChangedFile, aDraft, aRepoPrs, aRun, aSession, aThread } from '../testing/builders';
import { pr82BoxOverlapReport } from '../testing/diagramFixtures';
import { UpdateBanner } from '../update/UpdateBanner';
import {
  type Expected,
  find,
  findAll,
  layoutProblems,
  pageProblems,
  press,
  promptProblems,
  promptSaveErrorProblems,
  rerunConfirmProblems,
  rerunProgressProblems,
  SLACK,
  slideOverflowProblems,
  wait,
  waitForFinished,
  waitForSession,
} from './measureLayout';

const query = new URLSearchParams(location.search);
const reviewing = query.has('reviewing');
const finished = query.has('finished');
const rebasing = query.has('rebasepoll');
const newCommits = query.has('newcommits');
const terminals = query.has('terminals');
const promptSaveFails = query.has('promptsavefails');

const LONG_FILE = 'packages/storefront/app/components/checkout/delivery_options_summary.ts';
const OFF_MAP = 'packages/storefront/README.md';
const FILES = [
  LONG_FILE,
  'packages/storefront/app/components/checkout/delivery_address_form.ts',
  'packages/storefront/app/services/shipping_rates.ts',
  'docs/adr/0002-hc-runner.md',
  'README.md',
];
const PREAMBLE = Array.from({ length: 40 }, (_, i) => `export const ZONE_${i + 1} = ${i + 1};\n`);
const AFTER = PREAMBLE.length;
const HEAD = `${PREAMBLE.join('')}export interface Option {
  name: string;
  price: number;
}

// The cheapest option that still arrives in time.
export function cheapest(options: Option[], limit: number): Option | undefined {
  const inTime = options.filter((option) => option.price <= limit);
  return inTime.toSorted((a, b) => a.price - b.price)[0];
  // The options come sorted by carrier and then by speed, so they are sorted by price here: the summary, the address form and the shipping rates service all expect the cheapest first.
}
`;

const session = aSession({
  repo: '/code/example-shop',
  prNumber: 128,
  title: 'Show the cheapest delivery option first in the checkout summary',
  headSha: 'a'.repeat(40),
  worktreePath: '/home/reviewer/.review-fox/worktrees/example-shop-128',
  createdAt: '2026-01-01T12:00:00.000Z',
  prUrl: 'https://github.com/example/example-shop/pull/128',
  rebase: rebasing
    ? {
        status: 'running',
        fromHead: 'a'.repeat(40),
        steps: [
          { label: 'Fetch the new commits', status: 'done', startedAt: null, finishedAt: null },
          { label: 'Move the drafts', status: 'active', startedAt: null, finishedAt: null },
        ],
        error: null,
        result: null,
      }
    : null,
});

const files = [
  ...FILES.map((path) =>
    aChangedFile({
      path,
      additions: 4,
      hunks: [{ oldStart: AFTER + 1, oldLines: 7, newStart: AFTER + 1, newLines: 11 }],
    }),
  ),
  aChangedFile({
    path: 'packages/storefront/app/components/checkout/delivery_estimate.ts',
    oldPath: 'packages/storefront/app/helpers/delivery_estimate.ts',
    status: 'renamed',
    additions: 0,
    deletions: 0,
  }),
];

const draft = (id: number, title: string, body: string, lines = 2): Draft =>
  aDraft({
    id,
    agentRunId: 2,
    findingId: id,
    file: query.has('offmap') ? OFF_MAP : LONG_FILE,
    line: AFTER + 8,
    endLine: AFTER + 7 + lines,
    body: `**${title}**\n\n${body}`,
    anchoredSha: session.headSha,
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
    `The summary reads the first option (${LONG_FILE}:${AFTER + 9}) without checking that there is one.

\`\`\`ts
const option = cheapest(options, limit) ?? { name: 'Collect in store', price: 0, estimatedDays: 0 };
\`\`\``,
  ),
  draft(
    3,
    'The price limit is inclusive',
    `Other callers (\`${FILES[2] ?? ''}:12\`) treat the limit as exclusive.`,
    1,
  ),
];

const numbered = (n: number, line: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => line(i + 1)).join('\n');
const fixLines = (n: number) =>
  numbered(n, (i) => `const option${i} = cheapest(options, limit + ${i});`);

const aboveOthersWithFix = (id: number, title: string, body: string, suggestedFix: string) => ({
  ...draft(id, title, body),
  line: AFTER - 10,
  endLine: AFTER - 10,
  suggestedFix,
});
const draftsToEdit = [
  aboveOthersWithFix(4, 'Name the limit', 'Call it maxPrice.', 'const maxPrice = limit;'),
  aboveOthersWithFix(
    5,
    'Every option is listed',
    numbered(200, (i) => `Line ${i} of a long comment.`),
    fixLines(200),
  ),
  aboveOthersWithFix(
    6,
    'The options are sorted twice',
    numbered(6, (i) => `Reason ${i}.`),
    numbered(5, (i) => `sort(options${i});`),
  ),
];

const followUpDraft = (): Draft =>
  aDraft({
    id: 7,
    agentRunId: 2,
    agentKey: 'follow-up',
    agentName: 'Follow-up',
    file: LONG_FILE,
    line: AFTER + 7,
    body: 'It could be, but the summary is the only caller, so a plain function keeps it simple.',
    anchoredSha: session.headSha,
    onDiff: false,
    followUp: { threadNodeId: thread.nodeId ?? '', commentId: '1' },
    state: query.has('added') ? 'accepted' : 'suggested',
  });

function shownDrafts(): Draft[] {
  if (reviewing) return [];
  if (query.has('toanswer')) return [...drafts, followUpDraft()];
  const editing = Number(query.get('editing') ?? 0);
  if (editing === 0) return drafts;
  return [
    ...drafts.map((d) => (d.id === 1 ? { ...d, suggestedFix: fixLines(30) } : d)),
    ...draftsToEdit.filter((d) => d.id === editing),
  ];
}

const thread = aThread({
  path: LONG_FILE,
  line: AFTER + 7,
  comments: [
    {
      id: '1',
      author: 'reviewer',
      body: 'Should this be a method on the option list?',
      createdAt: '2026-01-01T12:00:00.000Z',
      url: 'https://github.com/example/example-shop/pull/128#discussion_r1',
    },
  ],
});

const threads: ReviewThreadList = {
  threads: [thread],
  toAnswer: query.has('toanswer') ? [thread] : [],
  error: null,
};

const graph: Diagram = {
  version: 3,
  layers: [
    { id: 'ui', label: 'Checkout pages & components' },
    { id: 'services', label: 'Persistence & external services' },
  ],
  groups: [],
  nodes: [
    { id: 'summary', label: 'Summary', kind: 'ui', layer: 'ui', files: FILES, changed: true },
    { id: 'page', label: 'Checkout page', kind: 'ui', layer: 'ui', files: [], changed: false },
    { id: 'rates', label: 'Rates', kind: 'service', layer: 'services', files: [], changed: false },
    {
      id: 'carrier',
      label: 'Carrier delivery rate provider',
      kind: 'external',
      layer: 'services',
      files: [],
      changed: false,
    },
  ],
  edges: [
    { from: 'summary', to: 'rates' },
    { from: 'summary', to: 'carrier', label: 'asks for live rates' },
    { from: 'page', to: 'rates', label: 'quotes delivery' },
    { from: 'page', to: 'carrier', label: 'memoizes the provider' },
  ],
};

const groupedGraph: Diagram = {
  version: 3,
  layers: [
    { id: 'web', label: 'Web UI' },
    { id: 'api', label: 'HTTP API' },
    { id: 'services', label: 'Server services' },
    { id: 'storage', label: 'Storage & integrations' },
    { id: 'external', label: 'External systems' },
  ],
  groups: [
    { id: 'review', label: 'Review', layer: 'services' },
    { id: 'drafts', label: 'Drafts services', layer: 'services' },
    { id: 'git', label: 'GitHub & git', layer: 'storage' },
  ],
  nodes: [
    {
      id: 'shell',
      label: 'App shell & API client',
      kind: 'ui',
      layer: 'web',
      files: [],
      changed: true,
    },
    {
      id: 'app',
      label: 'Fastify app & startup',
      kind: 'controller',
      layer: 'api',
      files: [],
      changed: true,
    },
    {
      id: 'plan',
      label: 'Review plan, prompts & rules',
      kind: 'service',
      layer: 'services',
      group: 'review',
      files: FILES,
      changed: true,
    },
    {
      id: 'runs',
      label: 'Agent runs & drivers',
      kind: 'service',
      layer: 'services',
      group: 'review',
      files: [],
      changed: true,
    },
    {
      id: 'drafts',
      label: 'Drafts',
      kind: 'service',
      layer: 'services',
      group: 'drafts',
      files: [],
      changed: false,
    },
    { id: 'db', label: 'SQLite database', kind: 'db', layer: 'storage', files: [], changed: false },
    {
      id: 'client',
      label: 'GitHub client',
      kind: 'service',
      layer: 'storage',
      group: 'git',
      files: [],
      changed: true,
    },
    {
      id: 'gh',
      label: 'GitHub (gh)',
      kind: 'external',
      layer: 'external',
      files: [],
      changed: false,
    },
  ],
  edges: [
    { from: 'shell', to: 'app', label: 'HTTP' },
    { from: 'app', to: 'plan', label: 'auto-start' },
    { from: 'plan', to: 'db', label: 'agent_runs.head_sha' },
    { from: 'runs', to: 'drafts' },
    { from: 'plan', to: 'client', label: 'threads & PR' },
    { from: 'client', to: 'gh', label: 'gh CLI/API' },
  ],
};

const LANES = ['Pages', 'Components', 'Client', 'Routes', 'Services', 'Storage', 'Providers'];
const wideGraph: Diagram = {
  version: 3,
  layers: LANES.map((label) => ({ id: label, label })),
  groups: [],
  nodes: LANES.flatMap((layer) =>
    ['one', 'two'].map((n) => ({
      id: `${layer}-${n}`,
      label: `${layer} ${n}`,
      kind: 'service',
      layer,
      files: [],
      changed: false,
    })),
  ),
  edges: LANES.slice(1).map((layer, i) => ({ from: `${LANES[i] ?? ''}-one`, to: `${layer}-one` })),
};

function shownGraph(): Diagram {
  if (query.has('widemap')) return wideGraph;
  if (query.has('groupedmap')) return groupedGraph;
  if (query.has('pr82map')) return pr82BoxOverlapReport;
  return graph;
}

const run = (id: number, agentKey: string, name: string): AgentRun =>
  aRun({
    id,
    agentKey,
    name,
    status: 'done',
    verdict: 'clean',
    startedAt: '2026-01-01T12:00:00.000Z',
    finishedAt: '2026-01-01T12:01:00.000Z',
    inputTokens: 12_000,
    outputTokens: 800,
    summary: 'Nothing else stands out.',
  });

const TERMINAL_COMMAND = 'hc attach review-1-security';
const RERUN_STARTED: AgentRun[] = [
  run(101, 'cartographer', 'Cartographer'),
  run(102, 'security', 'Security'),
].map((r) => ({ ...r, status: 'working', finishedAt: null }));

const LONG_PROMPT_LINES = 150;
const promptLines = (part: string) =>
  Array.from({ length: LONG_PROMPT_LINES }, (_, i) => `${part} rule ${i + 1}.`).join('\n');

const replies: Record<string, unknown> = {
  '/api/settings': {
    theme: 'navy',
    fontScale: Number(query.get('scale') ?? 1),
    roots: ['/code/example'],
    scanDepth: 2,
    checkForUpdates: false,
    version: '0.0.0',
  },
  '/api/update': {
    current: '1.2.0',
    latest: { version: '1.3.0', url: 'https://example.com/releases/v1.3.0' },
    available: true,
    canApply: true,
    reason: null,
    agentsRunning: false,
    lastResult: null,
  } satisfies UpdateStatus,
  '/api/runner': { terminals, fallback: null },
  '/api/sessions/1/agents/tests/terminal': { command: TERMINAL_COMMAND },
  '/api/repo-prs': query.has('noremote')
    ? {
        noGitHubRemote:
          'This repo has no GitHub remote, so it has no PRs. Add one with `git remote add origin <GitHub URL>` to review its PRs; you can still review your local changes.',
      }
    : aRepoPrs(),
  '/api/local-bases': {
    defaultBase: 'origin/main',
    branch: 'faster-checkout',
    branches: ['main', 'origin/main', 'faster-checkout'],
  } satisfies LocalBases,
  '/api/sessions/1/files': files,
  '/api/sessions/1/drafts': shownDrafts(),
  '/api/sessions/1/review-threads': threads,
  '/api/sessions/1/config': {
    error: null,
    reviewerErrors: [],
    customised: [],
  } satisfies SessionConfig,
  '/api/sessions/1/size': {
    changedLines: 1500,
    threshold: 1000,
    large: true,
    excluded: [],
  } satisfies DiffSize,
  '/api/sessions/1/diagram': {
    runId: 1,
    createdAt: '2026-01-01T12:01:00.000Z',
    graph: shownGraph(),
    layout: { positions: {}, layers: {}, groups: {} },
    stale: false,
  } satisfies SessionDiagram,
  '/api/sessions/1/diagram/chat': { nodeIds: [] },
  '/api/sessions/1/rerun-all': RERUN_STARTED,
  '/api/sessions/1/agents/cartographer/prompt': {
    before: `${promptLines('Fixed')}\n`,
    text: 'Map the change.',
    after: `\n${promptLines('Closing')}`,
    editable: true,
    overridden: false,
  } satisfies PromptView,
  ...(newCommits && {
    '/api/sessions/1/remote-head': { headSha: 'b'.repeat(40), changed: true },
  }),
};

// eslint-disable-next-line unicorn/no-global-object-property-assignment -- the page has no server: this stands in for it
window.fetch = (input, init) => {
  const { pathname, searchParams } = new URL(
    input instanceof Request ? input.url : input,
    location.href,
  );
  if (pathname === '/api/sessions/1/diff') {
    const path = searchParams.get('path');
    const base = HEAD.split('\n')
      .slice(0, AFTER + 7)
      .join('\n');
    return Promise.resolve(Response.json({ path, oldPath: null, base, head: HEAD, binary: false }));
  }
  if (pathname === '/api/sessions/1/worktree')
    return Promise.resolve(
      Response.json({ error: 'The head commit is not in the repo' }, { status: 409 }),
    );
  if (pathname === '/api/prs')
    return Promise.resolve(
      Response.json({ error: 'PR URL is for evil/x, not example/example-shop' }, { status: 400 }),
    );
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  if (
    promptSaveFails &&
    method !== 'GET' &&
    pathname === '/api/sessions/1/agents/cartographer/prompt'
  )
    return Promise.resolve(
      Response.json({ error: 'The instructions could not be saved' }, { status: 500 }),
    );
  if (pathname === '/api/sessions/1')
    return Promise.resolve(Response.json({ error: 'The server is down' }, { status: 500 }));
  const reply = replies[pathname];
  return Promise.resolve(
    reply === undefined
      ? Response.json({ error: 'Not in the smoke page' }, { status: 404 })
      : Response.json(reply),
  );
};

class FinishedRuns extends EventTarget {
  constructor() {
    super();
    const runs = [run(1, 'cartographer', 'Cartographer'), run(2, 'security', 'Security')];
    if (reviewing)
      runs.push(
        {
          ...run(3, 'tests', 'Tests'),
          status: 'working',
          startedAt: new Date(Date.now() - 95_000).toISOString(),
          finishedAt: null,
        },
        { ...run(4, 'style', 'Style'), status: 'error', error: 'The agent exited early' },
        { ...run(5, 'domain', 'Domain Rules'), status: 'queued', finishedAt: null },
      );
    const send = (sent: AgentRun[], ms = 0) =>
      setTimeout(
        () => this.dispatchEvent(new MessageEvent('runs', { data: JSON.stringify(sent) })),
        ms,
      );
    const tests = run(3, 'tests', 'Tests');
    if (finished) {
      send([...runs, { ...tests, status: 'working', finishedAt: null }]);
      send([...runs, tests], 300);
    } else send(runs);
  }
  close() {
    // nothing to close
  }
}

declare global {
  interface Window {
    smokeLayout?: (clicks: string[], expected: Expected) => Promise<string[]>;
    smokePage?: () => string[];
    smokeScreen?: (clicks: string[], says: string) => Promise<string[]>;
    smokePress?: (name: string) => Promise<void>;
    smokePaste?: (url: string) => Promise<void>;
    smokeRebaseBoxes?: () => Promise<string[]>;
    smokeTerminalMessage?: () => Promise<string[]>;
    smokeSlideOverflow?: (name: string) => Promise<string[]>;
    smokeRerunConfirm?: () => Promise<string[]>;
    smokeRerunProgress?: (runs: number) => Promise<string[]>;
    smokePrompt?: () => string[];
    smokePromptSaveError?: () => string[];
  }
}

const REBASE_BOXES = [
  { name: 'the new-commits banner', selector: '.session > [role=status]' },
  { name: 'the rebase steps', selector: '.session > ol.steps' },
  { name: 'the poll error', selector: '.session > [role=alert]' },
];

async function rebaseBoxProblems(): Promise<string[]> {
  await waitForSession();
  window.dispatchEvent(new Event('focus'));
  await wait(1000);
  const boxes = [...REBASE_BOXES, { name: 'the session body', selector: '.session-body' }].map(
    ({ name, selector }) => ({ name, rect: find(selector)?.getBoundingClientRect() }),
  );
  const missing = boxes.filter((b) => !b.rect).map((b) => `${b.name} is not shown`);
  if (missing.length > 0) return missing;
  return boxes
    .slice(1)
    .map((next, i) => ({ box: boxes[i], next }))
    .filter(({ box, next }) => (box?.rect?.bottom ?? 0) > (next.rect?.top ?? 0) + SLACK)
    .map(({ box, next }) => `${box?.name ?? ''} ends below the top of ${next.name}`);
}

const TERMINAL_MESSAGE = `Opened. Or run ${TERMINAL_COMMAND}`;

const clips = (el: HTMLElement): boolean => getComputedStyle(el).overflow !== 'visible';

async function terminalMessageProblems(): Promise<string[]> {
  const card = find('article[aria-label="Tests"]');
  if (!card) return ['the Tests card is not shown'];
  const message = () =>
    findAll('span', card).find((el) => el.textContent.trim() === TERMINAL_MESSAGE);
  for (let i = 0; i < 50 && !message(); i++) await wait(100);
  const shownMessage = message();
  if (!shownMessage) return [`the Tests card does not say "${TERMINAL_MESSAGE}"`];
  const range = document.createRange();
  range.selectNodeContents(shownMessage);
  const lines = [...range.getClientRects()].filter((r) => r.width > 0);
  const boxes: { name: string; el: HTMLElement }[] = [{ name: 'the Tests card', el: card }];
  for (let el = shownMessage.parentElement; el && el !== card; el = el.parentElement)
    if (clips(el)) boxes.push({ name: `its clipping box .${el.className}`, el });
  const outside = (box: DOMRect) =>
    lines.filter(
      (r) =>
        r.left < box.left - SLACK ||
        r.right > box.right + SLACK ||
        r.top < box.top - SLACK ||
        r.bottom > box.bottom + SLACK,
    ).length;
  return boxes
    .map(({ name, el }) => ({ name, cut: outside(el.getBoundingClientRect()) }))
    .filter(({ cut }) => cut > 0)
    .map(
      ({ name, cut }) =>
        `"${TERMINAL_MESSAGE}" runs outside ${name} (${cut} of ${lines.length} lines)`,
    );
}

Object.assign(window, {
  EventSource: FinishedRuns,
  smokeLayout: async (clicks: string[], expected: Expected) => {
    try {
      await waitForSession();
      for (const name of clicks) await press(name);
      if (expected.finished === true) await waitForFinished();
      return layoutProblems(expected);
    } catch (e) {
      return [String(e)];
    }
  },
  smokePage: pageProblems,
  smokeScreen: async (clicks: string[], says: string) => {
    try {
      for (const name of clicks) await press(name);
      return document.body.textContent.includes(says) ? [] : [`the screen does not say "${says}"`];
    } catch (e) {
      return [String(e)];
    }
  },
  smokePress: press,
  smokePaste: async (url: string) => {
    const box = document.querySelector<HTMLInputElement>('input[aria-label="Search open PRs"]');
    if (!box) throw new Error('the repo page has no search box');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, url);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.form?.requestSubmit();
    for (let i = 0; i < 100 && !document.querySelector('[role=alert]'); i++)
      await new Promise((r) => setTimeout(r, 100));
  },
  smokeRebaseBoxes: rebaseBoxProblems,
  smokeTerminalMessage: terminalMessageProblems,
  smokeSlideOverflow: slideOverflowProblems,
  smokeRerunConfirm: rerunConfirmProblems,
  smokeRerunProgress: rerunProgressProblems,
  smokePrompt: promptProblems,
  smokePromptSaveError: promptSaveErrorProblems,
});

localStorage.clear();
const railWidth = query.get('rail');
if (railWidth !== null) localStorage.setItem('review-fox.railWidth', railWidth);

const noop = () => {
  // the harness has no other screen to go to
};

const repos = query.has('samename')
  ? [
      { name: 'shop', path: '/code/client-one/shop', lastOpened: null },
      { name: 'shop', path: '/code/client-two/shop', lastOpened: null },
      { name: 'blog', path: '/code/client-one/blog', lastOpened: null },
    ]
  : Array.from({ length: 12 }, (_, i) => ({
      name: `shop-${i + 1}`,
      path: `/code/example/shop-${i + 1}`,
      lastOpened: null,
    }));

const localReview = aSession({
  id: 2,
  kind: 'local',
  repo: '/code/example-shop',
  title: 'Your changes on faster-checkout',
  baseRef: 'origin/main',
  createdAt: '2026-01-01T12:00:00.000Z',
});

function Harness() {
  const settings = useSettings();
  if (query.has('broken'))
    return (
      <RecreateWorkspace
        session={{ ...session, worktreeOk: false }}
        onSession={noop}
        onLeave={noop}
      />
    );
  const gear = <SettingsButton {...settings} onRepos={noop} />;
  if (query.has('repo'))
    return (
      <>
        <RepoStart
          repo={{ name: 'example-shop', path: '/code/example-shop', lastOpened: null }}
          sessions={query.has('reopen') ? [session, localReview] : [session]}
          search={null}
          onSearch={noop}
          onSession={noop}
          onHome={noop}
        />
        {gear}
      </>
    );
  if (query.has('home'))
    return (
      <>
        <UpdateBanner checkForUpdates={query.has('update')} />
        <Home
          home={{
            repos,
            reposError: null,
            refreshing: false,
            sessions: [session],
            sessionsError: null,
            reload: noop,
            reloadRepos: noop,
            showRepos: noop,
            removeSession: noop,
          }}
          settings={settings.settings}
          onSettings={noop}
          onRepo={noop}
          onSession={noop}
        />
        {gear}
      </>
    );
  return (
    <SessionView
      session={session}
      settings={gear}
      onLeave={noop}
      onClosed={noop}
      onSession={noop}
    />
  );
}

const root = document.querySelector('#root');
if (!root) throw new Error('the harness page has no #root element');
createRoot(root).render(<Harness />);
