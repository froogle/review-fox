import '../styles/index.css';
import '../styles/themes.css';

import { createRoot } from 'react-dom/client';

import type { Diagram, DiagramNode, SessionDiagram } from '../api';
import { SessionView } from '../session/SessionView';
import { aChangedFile, aDraft, aRepoPrs, aRun, aSession } from '../testing/builders';
import { find, press } from './measureLayout';

const CHANGED = 'src/checkout/summary.ts';
const LINES = 200;
const text = (name: string) =>
  Array.from({ length: LINES }, (_, i) => `export const ${name}${i + 1} = ${i + 1};`).join('\n');

const session = aSession({ prNumber: 60, title: 'Show the cheapest delivery option first' });

const CARRIERS = [
  'courier',
  'freight',
  'parcels',
  'depot',
  'lockers',
  'pallets',
  'returns',
  'customs',
  'drones',
  'vans',
  'bikes',
  'trains',
  'ferries',
];

const box = (id: string, layer: string, group?: string): DiagramNode => ({
  id,
  label: id.charAt(0).toUpperCase() + id.slice(1),
  kind: 'service',
  layer,
  files: [id === 'summary' ? CHANGED : `src/${layer}/${id}.ts`],
  changed: id === 'summary',
  ...(group !== undefined && { group }),
});

const graph: Diagram = {
  version: 4,
  layers: [
    { id: 'ui', label: 'Checkout pages' },
    { id: 'api', label: 'API' },
    { id: 'services', label: 'Services' },
    { id: 'data', label: 'Storage' },
    { id: 'external', label: 'Carriers' },
  ],
  groups: [
    { id: 'pages', label: 'Pages', layer: 'ui' },
    { id: 'pricing', label: 'Pricing', layer: 'services' },
    { id: 'store', label: 'Store', layer: 'data' },
  ],
  nodes: [
    box('summary', 'ui', 'pages'),
    box('page', 'ui', 'pages'),
    box('router', 'api'),
    box('auth', 'api'),
    box('rates', 'services', 'pricing'),
    box('quotes', 'services', 'pricing'),
    box('db', 'data', 'store'),
    box('cache', 'data', 'store'),
    box('carrier', 'external'),
    ...CARRIERS.map((id) => box(id, 'external')),
  ],
  edges: [
    {
      from: 'summary',
      to: 'router',
      label: 'loads the summary',
      why: 'The summary page asks the API for the options it shows.',
      sites: [{ file: CHANGED, line: 150 }],
    },
    { from: 'page', to: 'router' },
    {
      from: 'router',
      to: 'auth',
      label: 'checks the session',
      sites: [{ file: 'src/api/router.ts', line: 150 }],
    },
    { from: 'router', to: 'rates', label: 'asks for rates' },
    { from: 'rates', to: 'quotes', label: 'builds quotes' },
    { from: 'summary', to: 'db', label: 'reads saved options' },
    { from: 'summary', to: 'cache' },
    { from: 'summary', to: 'carrier', label: 'tracks parcels' },
    { from: 'carrier', to: 'quotes', label: 'pushes prices' },
    { from: 'db', to: 'page', label: 'notifies' },
    ...CARRIERS.map((id) => ({ from: 'summary', to: id })),
  ],
};

const isGrowing = new URLSearchParams(location.search).has('growing');
const ADDED = new Set(['auth', 'quotes', 'cache', ...CARRIERS.slice(0, 6)]);
const firstCut: Diagram = {
  ...graph,
  nodes: graph.nodes.filter((node) => !ADDED.has(node.id)),
  edges: graph.edges.filter((edge) => !ADDED.has(edge.from) && !ADDED.has(edge.to)),
};

const storedMap: SessionDiagram = {
  runId: 1,
  createdAt: '2026-01-01T12:01:00.000Z',
  graph: isGrowing ? firstCut : graph,
  layout: { positions: {}, layers: {}, groups: {} },
  stale: false,
};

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
      path: CHANGED,
      hunks: [{ oldStart: 28, oldLines: 3, newStart: 28, newLines: 4 }],
    }),
  ],
  '/api/sessions/1/drafts': [
    aDraft({
      id: 1,
      file: CHANGED,
      line: 30,
      endLine: 30,
      body: '**The rate table is read for every option**',
      anchoredSha: session.headSha,
    }),
  ],
  '/api/sessions/1/review-threads': { threads: [], toAnswer: [], error: null },
  '/api/sessions/1/config': { error: null, reviewerErrors: [], customised: [] },
  '/api/sessions/1/size': { changedLines: 4, threshold: 1000, large: false, excluded: [] },
  '/api/sessions/1/diagram': storedMap,
  '/api/sessions/1/diagram/chat': { nodeIds: [] },
};

// eslint-disable-next-line unicorn/no-global-object-property-assignment -- the page has no server: this stands in for it
window.fetch = (input) => {
  const { pathname, searchParams } = new URL(
    input instanceof Request ? input.url : input,
    location.href,
  );
  const path = searchParams.get('path') ?? '';
  if (pathname === '/api/sessions/1/diff')
    return Promise.resolve(
      Response.json({ path, oldPath: null, base: text('old'), head: text('line'), binary: false }),
    );
  if (pathname === '/api/sessions/1/file')
    return Promise.resolve(Response.json({ path, content: text('code'), binary: false }));
  const reply = replies[pathname];
  return Promise.resolve(
    reply === undefined
      ? Response.json({ error: 'Not in the smoke page' }, { status: 404 })
      : Response.json(reply),
  );
};

const cartographerRun = (status: 'working' | 'done') =>
  aRun({ id: 1, agentKey: 'cartographer', name: 'Cartographer', status, step: 'slice' });

class CartographerRuns extends EventTarget {
  constructor() {
    super();
    const runs = [cartographerRun(isGrowing ? 'working' : 'done')];
    setTimeout(() => this.send('runs', runs), 0);
    Object.assign(window, {
      smokeFinishMap: ({ grows }: { grows: boolean }) => {
        if (grows) storedMap.graph = graph;
        this.send('run', cartographerRun('done'));
      },
    });
  }
  send(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
  close() {
    return undefined;
  }
}

async function until(test: () => boolean): Promise<boolean> {
  for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 100));
  return test();
}

Object.assign(window, {
  EventSource: CartographerRuns,
  smokePress: async (name: string) => {
    if (!(await until(() => find('[data-draft-id]') !== null))) return ['the session did not load'];
    try {
      await press(name);
      return [];
    } catch (e) {
      return [String(e)];
    }
  },
});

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
