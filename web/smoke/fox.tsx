import '../styles/index.css';
import '../styles/themes.css';

import { type JSX, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { AgentDetail } from '../agents/AgentDetail';
import { AgentSidebar } from '../agents/AgentSidebar';
import { RerunAll } from '../agents/RerunAll';
import type { AgentRun, PostedReview, ReviewPreview, Session } from '../api';
import { AgentProgress } from '../ask/AgentProgress';
import { DiagramSteps } from '../diagram/DiagramSteps';
import { Home } from '../home/Home';
import { RepoList } from '../home/RepoList';
import { CreationProgress } from '../home/SessionCreation';
import { PostReview } from '../posting/PostReview';
import { NewCommitsBanner } from '../session/NewCommitsBanner';
import { aDraftsApi, aRebase, aRun, aSession } from '../testing/builders';
import { SessionProviders } from '../testing/sessionProviders';

const query = new URLSearchParams(location.search);
const posting = query.get('post');

const finished = (id: number, agentKey: string, name: string): AgentRun =>
  aRun({
    id,
    agentKey,
    name,
    status: 'done',
    verdict: 'clean',
    finishedAt: '2026-11-28T12:01:00.000Z',
  });
const runs = [
  finished(1, 'security', 'Security'),
  finished(2, 'cartographer', 'Cartographer'),
  aRun({
    id: 3,
    agentKey: 'domain',
    name: 'Domain Rules',
    status: 'done',
    verdict: 'no-rules',
    summary: 'No domain rules found.',
  }),
  aRun({
    id: 4,
    agentKey: 'code-quality',
    name: 'Code Quality / Standards',
    status: 'error',
    error: 'exited early',
  }),
];

const preview: ReviewPreview = {
  comments: [],
  body: 'Looks good to me.',
  outsideDiff: '',
  summaryDraftIds: [],
  followUps: [],
  ownPr: true,
  leftOut: { undecided: 0, stale: 0 },
};
const posted: PostedReview = {
  id: 1,
  sessionId: 1,
  githubReviewId: '1',
  event: 'COMMENT',
  url: 'https://github.com/example/example-shop/pull/128#pullrequestreview-1',
  postedAt: '2026-11-28T12:02:00.000Z',
};

const never = new Promise<Response>(() => undefined);

function answer(method: string, path: string): Promise<Response> {
  const route = `${method} ${path}`;
  if (route === 'GET /api/sessions/2/remote-head')
    return Promise.resolve(Response.json({ changed: true, headSha: 'f'.repeat(40) }));
  if (route === 'POST /api/sessions/1/rerun-all')
    return Promise.resolve(
      Response.json(runs.map((r) => ({ ...r, id: r.id + 10, status: 'working' }))),
    );
  if (route === 'POST /api/sessions/1/consolidated-preview')
    return posting === null ? never : Promise.resolve(Response.json(preview));
  if (route === 'POST /api/sessions/1/posted-reviews')
    return posting === 'hold' ? never : Promise.resolve(Response.json(posted));
  if (route === 'GET /api/sessions/1/config')
    return Promise.resolve(Response.json({ error: null, reviewerErrors: [], customised: [] }));
  if (route === 'GET /api/runner')
    return Promise.resolve(Response.json({ terminals: false, fallback: null }));
  if (route === 'GET /api/sessions/1/remote-head')
    return Promise.resolve(Response.json({ changed: false, headSha: 'h'.repeat(40) }));
  if (method === 'GET') return Promise.resolve(Response.json([]));
  return Promise.resolve(
    Response.json({ error: `Not in the smoke page: ${route}` }, { status: 404 }),
  );
}

// eslint-disable-next-line unicorn/no-global-object-property-assignment -- the page has no server: this stands in for it
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  return answer(init?.method ?? 'GET', url.pathname);
};

class SnapshotOfRuns extends EventTarget {
  close = () => undefined;

  constructor() {
    super();
    setTimeout(
      () => this.dispatchEvent(new MessageEvent('runs', { data: JSON.stringify(runs) })),
      0,
    );
  }
}
Object.assign(window, { EventSource: SnapshotOfRuns });

const ignore = () => undefined;

function Placement({ name, children }: { name: string; children: ReactNode }): JSX.Element {
  return (
    <section className="panel stack" data-placement={name} style={{ width: 440 }}>
      {children}
    </section>
  );
}

function RerunAllAlone({ session }: { session: Session }): JSX.Element {
  const [asking, setAsking] = useState(false);
  return (
    <RerunAll session={session} rebase={aRebase()} runs={runs} asking={asking} onAsk={setAsking} />
  );
}

function Gallery(): JSX.Element {
  const session = aSession({ prNumber: 128, title: 'Show the cheapest delivery option first' });
  return (
    <SessionProviders>
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'start', padding: 16 }}>
        <Placement name="home">
          <Home
            home={{
              repos: [],
              reposError: null,
              refreshing: false,
              sessions: [],
              sessionsError: null,
              reload: ignore,
              reloadRepos: ignore,
              showRepos: ignore,
              removeSession: ignore,
            }}
            settings={null}
            onSettings={ignore}
            onRepo={ignore}
            onSession={ignore}
          />
        </Placement>
        <Placement name="dig">
          <CreationProgress
            creation={{
              session: aSession({
                status: 'creating',
                steps: [
                  { label: 'Resolving PR', status: 'done', startedAt: null, finishedAt: null },
                  {
                    label: 'Fetching PR head',
                    status: 'active',
                    startedAt: new Date().toISOString(),
                    finishedAt: null,
                  },
                  {
                    label: 'Fetching base branch',
                    status: 'pending',
                    startedAt: null,
                    finishedAt: null,
                  },
                ],
              }),
              error: null,
              busy: true,
              start: () => Promise.resolve(),
              startLocal: () => Promise.resolve(),
              retry: ignore,
            }}
          />
        </Placement>
        <Placement name="sleep">
          <AgentDetail
            sessionId={1}
            run={finished(1, 'security', 'Security')}
            live={[]}
            reopened={0}
            drafts={aDraftsApi()}
          />
        </Placement>
        <Placement name="map">
          <DiagramSteps active={1} startedAt={new Date().toISOString()} />
        </Placement>
        <Placement name="ponder">
          <AgentProgress step="working" startedAt={Date.now()} />
        </Placement>
        <Placement name="perk">
          <NewCommitsBanner sessionId={2} onRebase={ignore} rebasing={false} />
        </Placement>
        <Placement name="tilt">
          <RepoList
            repos={[{ path: '/code/example-shop', name: 'example-shop', lastOpened: null }]}
            onOpen={ignore}
          />
        </Placement>
        <Placement name="shake">
          <RerunAllAlone session={session} />
        </Placement>
        <Placement name="agents">
          <AgentSidebar session={session} drafts={aDraftsApi()} rebase={aRebase()} />
        </Placement>
        <Placement name="carry">
          <PostReview sessionId={1} headSha={session.headSha} drafts={[]} reloadDrafts={ignore} />
        </Placement>
      </div>
    </SessionProviders>
  );
}

const root = document.querySelector('#root');
if (!root) throw new Error('the harness page has no #root element');
createRoot(root).render(<Gallery />);
