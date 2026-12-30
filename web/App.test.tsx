import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentRun, ChangedFile, Draft, Session } from './api';
import { App } from './App';
import type { EditorGeometry } from './code/DraftMargin';
import type { Reveal } from './sessionState/reviewFocus';
import { unloadBlocked } from './testing/beforeUnload';
import {
  aChangedFile,
  aChangedFileAt,
  aDraft,
  aPr,
  aRepoPrs,
  aRun,
  aSession,
  aThread,
} from './testing/builders';
import { fdnLayered } from './testing/diagramFixtures';
import { FakeEventSource } from './testing/fakeEventSource';
import { callsTo, sentJson } from './testing/fetchCalls';
import { moveHistory } from './testing/history';
import { warmMap } from './testing/warmMap';

vi.mock('./code/DiffEditor', async () => {
  const { useEffect, useState } = await import('react');
  const { FakeGeometry } = await import('./testing/fakeGeometry');
  const Fake = (p: {
    path: string;
    reveal: Reveal | null;
    fit: { line: number; endLine: number } | null;
    onSelectLines: (range: { line: number; endLine: number }) => void;
    onGeometry?: (geometry: EditorGeometry | null) => void;
  }) => {
    const [reveals] = useState(() => new Set<Reveal>());
    const { onGeometry } = p;
    useEffect(() => {
      onGeometry?.(new FakeGeometry(10));
    }, [onGeometry]);
    if (p.reveal) reveals.add(p.reveal);
    return (
      <div
        className="monaco-editor"
        data-testid="editor"
        data-path={p.path}
        data-reveal={p.reveal?.line ?? ''}
        data-reveals={reveals.size}
        data-fit={p.fit ? `${p.fit.line}–${p.fit.endLine}` : ''}
      >
        <button onClick={() => p.onSelectLines({ line: 3, endLine: 4 })}>Select lines 3–4</button>
      </div>
    );
  };
  return { DiffEditor: Fake, CodeEditor: Fake };
});

beforeAll(async () => {
  await warmMap();
});

const LABELS = [
  'Resolving PR',
  'Fetching PR head',
  'Fetching base branch',
  'Computing merge-base',
  'Creating worktree',
];
type StepStatus = 'pending' | 'active' | 'done' | 'failed';
const steps = (...statuses: StepStatus[]) =>
  LABELS.map((label, i) => {
    const status = statuses[i] ?? 'pending';
    return {
      label,
      status,
      startedAt: status === 'pending' ? null : new Date().toISOString(),
      finishedAt: null,
    };
  });

const session = aSession({
  steps: steps('done', 'done', 'done', 'done', 'done'),
  prUrl: 'https://github.com/acme/other/pull/7',
});

const broken = { ...session, worktreeOk: false };

const creating: Session = {
  ...session,
  title: '',
  baseSha: '',
  headSha: '',
  status: 'creating',
  steps: steps(),
  worktreeOk: false,
};

interface Api {
  sessions?: Session[];
  repos?: () => Response;
  openRepo?: () => Promise<Response>;
  prs?: () => Response;
  created?: Session[];
  polls?: (Session | (() => Response))[];
  held?: Record<string, { response: Promise<Response> }>;
  more?: Record<string, () => Response | Promise<Response>>;
}

function stubApi({
  sessions = [],
  repos,
  openRepo,
  prs,
  created,
  polls = [session],
  held = {},
  more = {},
}: Api = {}) {
  let posts = 0;
  let gets = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const route = `${method} ${url}`;
    const waiting = held[route];
    if (waiting) return waiting.response;
    const other = more[route];
    if (other) return other();
    if (route === 'GET /api/repos') {
      if (repos) return repos();
      return Response.json([
        { path: '/dev/recent', name: 'recent', lastOpened: '2026-11-02T10:00:00.000Z' },
        { path: '/dev/other', name: 'other', lastOpened: null },
      ]);
    }
    if (route === 'POST /api/repos/open')
      return openRepo ? openRepo() : Response.json({ ok: true });
    if (route === 'GET /api/sessions') return Response.json(sessions);
    if (route === `GET /api/repo-prs?repo=${encodeURIComponent('/dev/other')}`) {
      if (prs) return prs();
      return Response.json(
        aRepoPrs({ requested: [aPr({ additions: 12, deletions: 3, changedFiles: 2 })] }),
      );
    }
    if (route === 'POST /api/sessions') {
      if (created) return Response.json(created[Math.min(posts++, created.length - 1)]);
      const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      const pr = typeof body === 'object' && body !== null && 'pr' in body ? body.pr : null;
      return Response.json(sessions.find((s) => s.prNumber === pr) ?? session);
    }
    if (route === 'GET /api/sessions/1') {
      const poll = polls[Math.min(gets++, polls.length - 1)];
      return typeof poll === 'function' ? poll() : Response.json(poll);
    }
    if (route === 'POST /api/sessions/1/close')
      return Response.json({ ...session, status: 'closed' });
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const postedSession = (fetchMock: ReturnType<typeof stubApi>) =>
  fetchMock.mock.calls
    .filter(([url, init]) => url === '/api/sessions' && init?.method === 'POST')
    .map(([, init]): unknown => {
      const body = init?.body;
      if (typeof body !== 'string') throw new TypeError('POST /api/sessions without a JSON body');
      return JSON.parse(body);
    });

// How many times `url` was fetched with GET.
const requests = (fetchMock: ReturnType<typeof stubApi>, url: string) =>
  fetchMock.mock.calls.filter(([u, init]) => u === url && (init?.method ?? 'GET') === 'GET').length;

const closeRequests = (fetchMock: ReturnType<typeof stubApi>) =>
  fetchMock.mock.calls.map(([url]) => url).filter((url) => url.endsWith('/close'));

type Answer = () => Response | Promise<Response>;

function answersInTurn(first: Answer, ...rest: Answer[]) {
  let next = first;
  return () => {
    const answer = next;
    next = rest.shift() ?? next;
    return answer();
  };
}

// A response that waits until the test answers it.
function heldResponse() {
  let resolve = (_: Response) => {};
  const response = new Promise<Response>((r) => (resolve = r));
  return {
    response,
    // Resolves once the app has handled the answer.
    answer: (body: object, status = 200) =>
      act(async () => {
        resolve(Response.json(body, { status }));
        await new Promise((r) => setTimeout(r, 0));
      }),
  };
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

const stepItems = () =>
  within(screen.getByRole('list', { name: 'Creating workspace' }))
    .getAllByRole('listitem')
    .map((li) => [li.textContent, li.className]);

async function resume(name: RegExp) {
  const open = await screen.findByRole('list', { name: 'Open sessions' });
  await userEvent.click(within(open).getByRole('button', { name }));
}

async function pickRepo() {
  await userEvent.click(await screen.findByRole('button', { name: /other/ }));
}

async function startReview() {
  await userEvent.click(await screen.findByRole('button', { name: /#7 Add feature/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Start review' }));
}

describe('repo picker', () => {
  it('lists repos in server order and opens the one you pick', async () => {
    const fetchMock = stubApi();
    render(<App />);

    const list = await screen.findByRole('list', { name: 'Repos' });
    expect(
      screen.getByText('review-fox').closest('.brand')?.querySelector('[data-fox="face"]') ?? null,
    ).not.toBeNull();
    expect(
      within(list)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([expect.stringContaining('recent'), expect.stringContaining('other')]);

    await userEvent.click(screen.getByRole('button', { name: /other/ }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/repos/open',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ path: '/dev/other' }),
      }),
    );
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
  });

  it('shows a loading skeleton, then an error with Retry when the repo scan fails', async () => {
    let fail = true;
    stubApi({
      repos: () => (fail ? Response.json({ error: 'EACCES' }, { status: 500 }) : Response.json([])),
    });
    render(<App />);

    expect(screen.getByLabelText('Loading repos').getAttribute('aria-busy')).toBe('true');
    expect((await screen.findByRole('alert')).textContent).toContain('EACCES');

    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(
      (await screen.findByText('No git repos found under these folders.')).closest('.empty-state'),
    ).toBeTruthy();
  });
});

describe('repo filter', () => {
  const repo = (name: string, path = `/dev/${name}`) => ({ path, name, lastOpened: null });
  // Server order, not alphabetical; `other` lives under a path containing "rf", which must not match.
  const repos = () =>
    Response.json([
      repo('roofer'),
      repo('other', '/srv/rf/other'),
      repo('review-fox'),
      repo('sandbox'),
    ]);
  const shown = async () =>
    within(await screen.findByRole('list', { name: 'Repos' }))
      .getAllByRole('button')
      .map((b) => b.querySelector('strong')?.textContent);

  it('narrows the list by fuzzy match on name in its usual order, and clearing restores it', async () => {
    stubApi({ repos });
    render(<App />);
    const filter = await screen.findByRole('searchbox', { name: 'Filter repos' });

    await userEvent.type(filter, 'RF');
    expect(await shown()).toEqual(['roofer', 'review-fox']);

    await userEvent.clear(filter);
    expect(await shown()).toEqual(['roofer', 'other', 'review-fox', 'sandbox']);
  });

  it('says when nothing matches, keeping the box', async () => {
    stubApi({ repos });
    render(<App />);

    await userEvent.type(await screen.findByRole('searchbox', { name: 'Filter repos' }), 'zzz');

    expect(screen.getByText("No repos match 'zzz'")).toBeTruthy();
    expect(document.querySelector('[data-fox="tilt"]')).not.toBeNull();
    expect(screen.queryByRole('list', { name: 'Repos' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Filter repos' })).toBeTruthy();
  });

  it('has no filter box when the scan found no repos', async () => {
    stubApi({ repos: () => Response.json([]) });
    render(<App />);

    expect(await screen.findByText('No git repos found under these folders.')).toBeTruthy();
    expect(document.querySelector('[data-fox="peek"]')).not.toBeNull();
    expect(screen.queryByRole('searchbox', { name: 'Filter repos' })).toBeNull();
  });

  it('resets when you leave the picker', async () => {
    stubApi({ sessions: [session], repos });
    render(<App />);
    await userEvent.type(await screen.findByRole('searchbox', { name: 'Filter repos' }), 'rf');
    expect(await shown()).toEqual(['roofer', 'review-fox']);

    const open = screen.getByRole('list', { name: 'Open sessions' });
    await userEvent.click(within(open).getByRole('button', { name: /^PR #7 Add feature/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));

    expect(await shown()).toEqual(['roofer', 'other', 'review-fox', 'sandbox']);
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Filter repos' }).value).toBe(
      '',
    );
  });
});

describe('PR picker', () => {
  it("shows the repo's open PRs and starts a session for the one you pick", async () => {
    const fetchMock = stubApi();
    render(<App />);
    await pickRepo();

    const pr = await screen.findByRole('button', { name: /#7 Add feature/ });
    expect(pr.textContent).toContain('octocat');
    expect(pr.textContent).toContain('+12');
    expect(pr.textContent).toContain('−3');
    await userEvent.click(pr);
    await userEvent.click(screen.getByRole('button', { name: 'Start review' }));

    expect(postedSession(fetchMock)).toEqual([{ repo: '/dev/other', pr: 7 }]);
    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expect(screen.getByTitle(session.worktreePath)).toBeTruthy();
    // The title opens the PR on GitHub in a new tab.
    const link = screen.getByRole('link', { name: '#7 Add feature' });
    expect(link.getAttribute('href')).toBe('https://github.com/acme/other/pull/7');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('starts a session from a pasted PR URL, once you confirm it', async () => {
    const url = 'https://github.com/acme/other/pull/7';
    const lookup = `GET /api/prs?repo=${encodeURIComponent('/dev/other')}&q=${encodeURIComponent(url)}`;
    const fetchMock = stubApi({
      more: { [lookup]: () => Response.json({ prs: [aPr()], total: 1 }) },
    });
    render(<App />);
    await pickRepo();

    await userEvent.type(await screen.findByRole('searchbox', { name: 'Search open PRs' }), url);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    const ask = await screen.findByRole('dialog', { name: 'Start review' });
    expect(postedSession(fetchMock)).toEqual([]);
    await userEvent.click(within(ask).getByRole('button', { name: 'Start review' }));

    expect(postedSession(fetchMock)).toEqual([{ repo: '/dev/other', pr: 7 }]);
    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
  });

  it('shows step progress with the PR list disabled while the workspace is created', async () => {
    stubApi({
      created: [creating],
      polls: [{ ...creating, steps: steps('done', 'active') }, session],
    });
    render(<App />);
    await pickRepo();
    await startReview();

    await waitFor(() => expect(document.querySelector('li.step-active')).toBeTruthy());
    expect(document.querySelector('[data-fox="dig"]')).not.toBeNull();
    expect(stepItems()).toEqual([
      ['Resolving PR', 'step-done'],
      [expect.stringMatching(/^Fetching PR head\s*\d+s$/), 'step-active'],
      ['Fetching base branch', 'step-pending'],
      ['Computing merge-base', 'step-pending'],
      ['Creating worktree', 'step-pending'],
    ]);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /#7 Add feature/ }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Search' }).disabled).toBe(true);

    expect(
      await screen.findByRole('heading', { name: '#7 Add feature' }, { timeout: 3000 }),
    ).toBeTruthy();
  });

  it('a failed progress check shows its error and keeps checking, and the session opens once the server answers', async () => {
    stubApi({
      created: [creating],
      polls: [
        () => Response.json({ error: 'database locked' }, { status: 500 }),
        { ...creating, steps: steps('done', 'active') },
        session,
      ],
    });
    render(<App />);
    await pickRepo();
    await startReview();

    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert.textContent).toContain('Could not check progress, still trying');
    expect(alert.textContent).toContain('database locked');
    expect(screen.getByRole('list', { name: 'Creating workspace' })).toBeTruthy();

    expect(
      await screen.findByRole('heading', { name: '#7 Add feature' }, { timeout: 3000 }),
    ).toBeTruthy();
    expect(screen.queryByText('Could not check progress, still trying')).toBeNull();
  });

  it('shows which step failed with its error, and Retry starts again', async () => {
    const failed: Session = {
      ...creating,
      status: 'failed',
      steps: steps('done', 'failed'),
      error: "couldn't find remote ref",
    };
    const fetchMock = stubApi({ created: [creating, session], polls: [failed] });
    render(<App />);
    await pickRepo();
    await startReview();

    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert.textContent).toContain('Fetching PR head');
    expect(alert.textContent).toContain("couldn't find remote ref");
    expect(stepItems()[1]).toEqual(['Fetching PR head', 'step-failed']);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /#7 Add feature/ }).disabled).toBe(
      false,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(postedSession(fetchMock)).toEqual([
      { repo: '/dev/other', pr: 7 },
      { repo: '/dev/other', pr: 7 },
    ]);
    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
  });

  it('shows an error with Retry when the PR list fails to load, and an empty state', async () => {
    let fail = true;
    stubApi({
      prs: () =>
        fail
          ? Response.json({ error: 'gh: not logged in' }, { status: 500 })
          : Response.json(aRepoPrs()),
    });
    render(<App />);
    await pickRepo();

    expect((await screen.findByRole('alert')).textContent).toContain('gh: not logged in');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('You have no open PRs.')).toBeTruthy();
  });
});

describe('sessions', () => {
  it("shows an open session's PR number, title and repo name, with the repo's path on hover", async () => {
    stubApi({ sessions: [session] });
    render(<App />);

    const open = await screen.findByRole('list', { name: 'Open sessions' });
    const card = within(open).getByRole('button', { name: 'PR #7 Add feature other' });
    expect(within(card).getByText('other').title).toBe('/dev/other');
  });

  it('resumes an open session and closing it returns to the picker', async () => {
    const fetchMock = stubApi({ sessions: [session] });
    render(<App />);

    const open = await screen.findByRole('list', { name: 'Open sessions' });
    await userEvent.click(within(open).getByRole('button', { name: /^PR #7 Add feature/ }));
    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Close session' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/close',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it('a failed close says why, keeps the session on screen, and a second close works (#52)', async () => {
    let closes = 0;
    stubApi({
      sessions: [session],
      more: {
        'POST /api/sessions/1/close': () =>
          closes++ === 0
            ? Response.json({ error: 'disk full' }, { status: 500 })
            : Response.json({ ...session, status: 'closed' }),
      },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));

    const alert = await screen.findByText(/Could not close the session/);
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('disk full');
    expect(screen.getByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    const closeButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Close session' });
    expect(closeButton.disabled).toBe(false);

    await userEvent.click(closeButton);

    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(screen.queryByText(/Could not close the session/)).toBeNull();
  });

  it('resuming a PR session opens it again on the server and shows the rebase that starts (#77)', async () => {
    const rebasing: Session = {
      ...session,
      rebase: {
        status: 'running',
        fromHead: session.headSha,
        steps: [],
        error: null,
        result: null,
      },
    };
    const poll = heldResponse();
    const fetchMock = stubApi({
      sessions: [session],
      created: [rebasing],
      more: {
        'GET /api/sessions/1': answersInTurn(
          () => Response.json(session),
          () => poll.response,
        ),
      },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);

    expect(await screen.findByRole('list', { name: 'Rebasing session' })).toBeTruthy();
    expect(postedSession(fetchMock)).toEqual([{ repo: session.repo, pr: 7 }]);
  });

  it('closing a session opened from a repo returns to that repo with its PRs fetched again', async () => {
    const fetchMock = stubApi();
    render(<App />);
    await pickRepo();
    await startReview();
    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /#7 Add feature/ })).toBeTruthy();
    expect(requests(fetchMock, `/api/repo-prs?repo=${encodeURIComponent('/dev/other')}`)).toBe(2);
  });

  it('closing a session from the list returns home even if a repo was still opening', async () => {
    let finishOpening: (r: Response) => void = () => {};
    stubApi({
      sessions: [session],
      openRepo: () => new Promise<Response>((r) => (finishOpening = r)),
    });
    render(<App />);
    const list = await screen.findByRole('list', { name: 'Repos' });
    await userEvent.click(within(list).getByRole('button', { name: /other/ }));
    const open = screen.getByRole('list', { name: 'Open sessions' });
    await userEvent.click(within(open).getByRole('button', { name: /^PR #7 Add feature/ }));
    finishOpening(Response.json({ ok: true }));

    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));

    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it('All repos goes back home and loads the repos and open sessions again', async () => {
    const fetchMock = stubApi();
    render(<App />);
    await pickRepo();
    await screen.findByRole('heading', { name: 'other' });
    expect(requests(fetchMock, '/api/repos')).toBe(1);
    expect(requests(fetchMock, '/api/sessions')).toBe(1);

    await userEvent.click(screen.getByRole('button', { name: '← All repos' }));

    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(requests(fetchMock, '/api/repos')).toBe(2);
    expect(requests(fetchMock, '/api/sessions')).toBe(2);
  });

  it('Back leaves a session opened from a repo open and returns to that repo', async () => {
    const fetchMock = stubApi();
    render(<App />);
    await pickRepo();
    await startReview();
    await userEvent.click(await screen.findByRole('button', { name: '← Back' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(closeRequests(fetchMock)).toEqual([]);
  });

  it("Back leaves a session opened from Open sessions open, and goes to its repo's page", async () => {
    const fetchMock = stubApi({ sessions: [session] });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    const loads = requests(fetchMock, '/api/sessions');
    await userEvent.click(await screen.findByRole('button', { name: '← Back' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    const pr = await screen.findByRole('button', { name: /#7 Add feature/ });
    expect(within(pr).getByText('Open session')).toBeTruthy();
    expect(requests(fetchMock, '/api/sessions')).toBe(loads + 1);
    expect(closeRequests(fetchMock)).toEqual([]);
  });

  it('a rebase progress reply that arrives after Back does not reopen the session', async () => {
    const rebasing: Session = {
      ...session,
      rebase: {
        status: 'running',
        fromHead: session.headSha,
        steps: [],
        error: null,
        result: null,
      },
    };
    const poll = heldResponse();
    const fetchMock = stubApi({
      sessions: [rebasing],
      more: {
        'GET /api/sessions/1': answersInTurn(
          () => Response.json(rebasing),
          () => poll.response,
        ),
      },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await waitFor(() => expect(requests(fetchMock, '/api/sessions/1')).toBe(2));
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    await screen.findByRole('heading', { name: 'other' });

    await poll.answer(rebasing);

    expect(screen.getByRole('heading', { name: 'other' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull();
  });

  it('a close that finishes after Back leaves the session opened since on screen', async () => {
    const other = { ...session, id: 2, prNumber: 8, title: 'Fix bug' };
    const close = heldResponse();
    const fetchMock = stubApi({
      sessions: [session, other],
      held: { 'POST /api/sessions/1/close': close },
      more: { 'GET /api/sessions/2': () => Response.json(other) },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    await userEvent.click(await screen.findByRole('button', { name: '← All repos' }));
    await resume(/^PR #8 Fix bug/);
    expect(await screen.findByRole('heading', { name: '#8 Fix bug' })).toBeTruthy();
    const loads = requests(fetchMock, '/api/sessions');

    await close.answer({ ...session, status: 'closed' });

    expect(screen.getByRole('heading', { name: '#8 Fix bug' })).toBeTruthy();
    expect(window.location.hash).toBe('#/session/2');
    expect(requests(fetchMock, '/api/sessions')).toBe(loads + 1); // home's lists still reload
  });

  it('home ignores an open sessions reply that a newer one has overtaken', async () => {
    const close = heldResponse();
    const fetchMock = stubApi({
      sessions: [session],
      held: { 'POST /api/sessions/1/close': close },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));

    // Back's load is sent before the close finishes, but answers after the load the close starts.
    const stale = heldResponse();
    const fresh = heldResponse();
    const loads = [stale, fresh];
    const answer = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (url, init) => {
      const next = url === '/api/sessions' ? loads.shift() : undefined;
      if (next) return next.response;
      if (!answer) throw new Error('stubApi has no implementation');
      return answer(url, init);
    });
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    await close.answer({ ...session, status: 'closed' });
    await fresh.answer([]);
    await screen.findByRole('button', { name: /#7 Add feature/ });
    expect(screen.queryByText('Open session')).toBeNull();

    await stale.answer([session]);

    expect(screen.queryByText('Open session')).toBeNull();
  });

  it('resuming a session whose workspace is broken rebuilds it and keeps the session', async () => {
    const fetchMock = stubApi({
      sessions: [broken],
      more: { 'POST /api/sessions/1/worktree': () => Response.json(session) },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('missing or broken');
    for (const kept of ['drafts', 'agent results', 'map', 'kept'])
      expect(alert.textContent).toContain(kept);
    expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Rebuild workspace' }));

    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/worktree',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(closeRequests(fetchMock)).toEqual([]);
    expect(postedSession(fetchMock)).toEqual([]);
    expect(window.location.hash).toBe('#/session/1');
  });
  it("Back leaves a broken session opened from Open sessions open, and goes to its repo's page", async () => {
    const fetchMock = stubApi({ sessions: [broken] });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: '← Back' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    const pr = await screen.findByRole('button', { name: /#7 Add feature/ });
    expect(within(pr).getByText('Open session')).toBeTruthy();
    expect(closeRequests(fetchMock)).toEqual([]);
  });

  it('Back leaves a broken session opened from a repo open and returns to that repo', async () => {
    const fetchMock = stubApi({ created: [broken] });
    render(<App />);
    await pickRepo();
    await startReview();
    await screen.findByRole('button', { name: 'Rebuild workspace' });
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(closeRequests(fetchMock)).toEqual([]);
  });

  it('a failed rebuild says why and offers to rebuild again', async () => {
    const rebuild = heldResponse();
    stubApi({ sessions: [broken], held: { 'POST /api/sessions/1/worktree': rebuild } });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: 'Rebuild workspace' }));

    await rebuild.answer({ error: 'disk full' }, 500);

    expect(screen.getByRole('alert').textContent).toContain('disk full');
    const again = screen.getByRole('button', { name: 'Rebuild workspace' });
    expect(again.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull();
  });

  it('a broken session closed elsewhere says so when Rebuild is pressed', async () => {
    const fetchMock = stubApi({
      sessions: [broken],
      more: {
        'POST /api/sessions/1/worktree': () =>
          Response.json({ error: 'session 1 not found' }, { status: 404 }),
      },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: 'Rebuild workspace' }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('Session 1 was closed.'),
    );
    expect(screen.queryByRole('button', { name: 'Rebuild workspace' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
    expect(postedSession(fetchMock)).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(closeRequests(fetchMock)).toEqual([]);
  });

  it('Back while the workspace is rebuilding leaves the session, which stays left when the rebuild lands', async () => {
    const rebuild = heldResponse();
    const fetchMock = stubApi({
      sessions: [broken],
      held: { 'POST /api/sessions/1/worktree': rebuild },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: 'Rebuild workspace' }));
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    await screen.findByRole('heading', { name: 'other' });

    await rebuild.answer(session);

    expect(screen.getByRole('heading', { name: 'other' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull();
    expect(window.location.hash).not.toBe('#/session/1');
    expect(closeRequests(fetchMock)).toEqual([]);
  });

  describe('when the head commit is gone, starting over (#32)', () => {
    const headGone = () =>
      Response.json({ error: 'head commit is not in the repo' }, { status: 409 });
    const followUp = { threadNodeId: 'T1', commentId: 'C1' };
    const mix = [
      aDraft({ id: 1, state: 'suggested' }),
      aDraft({ id: 2, state: 'suggested' }),
      aDraft({ id: 3, state: 'accepted' }),
      aDraft({ id: 4, state: 'posted' }),
      aDraft({ id: 5, state: 'discarded' }),
      aDraft({ id: 6, state: 'suppressed' }),
      aDraft({ id: 7, state: 'suggested', followUp }),
    ];
    const draftsAre = (drafts: Draft[]) => () => Response.json(drafts);
    const local = { ...broken, kind: 'local' as const, prNumber: 0, title: 'Local changes' };

    function stubHeadGone({
      more = {},
      held = {},
      open = broken,
    }: Pick<Api, 'more' | 'held'> & { open?: Session } = {}) {
      return stubApi({
        sessions: [open],
        created: [{ ...session, id: 2 }],
        held,
        more: {
          'POST /api/sessions/1/worktree': headGone,
          'GET /api/sessions/1/drafts': draftsAre(mix),
          ...more,
        },
      });
    }

    async function rebuildFindsHeadGone(name = /^PR #7 Add feature/) {
      render(<App />);
      await resume(name);
      await userEvent.click(await screen.findByRole('button', { name: 'Rebuild workspace' }));
      return screen.findByRole('button', { name: 'Start over' });
    }

    const warning = () => screen.getByRole('alert').textContent;

    it('a workspace whose head is gone says what starting over loses, then starts over', async () => {
      const fetchMock = stubHeadGone();
      const startOver = await rebuildFindsHeadGone();

      await waitFor(() => expect(warning()).toContain('its 3 unposted drafts'));
      expect(warning()).toContain('head commit is no longer in the repo');
      expect(warning()).toContain(
        'Starting over closes this session: its 3 unposted drafts, its agent results and its map are not carried over.',
      );
      expect(warning()).toContain('Posted and discarded drafts still count in the new review.');
      expect(closeRequests(fetchMock)).toEqual([]);
      expect(postedSession(fetchMock)).toEqual([]);

      await userEvent.click(startOver);

      await waitFor(() => expect(window.location.hash).toBe('#/session/2'));
      expect(screen.getByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
      expect(postedSession(fetchMock)).toEqual([{ repo: '/dev/other', pr: 7 }]);
      const urls = fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`);
      expect(urls.indexOf('POST /api/sessions/1/close')).toBeGreaterThan(-1);
      expect(urls.indexOf('POST /api/sessions/1/close')).toBeLessThan(
        urls.indexOf('POST /api/sessions'),
      );
    });

    it('in a local session the unposted drafts are lost, with no word of a new review', async () => {
      stubHeadGone({ open: local });
      await rebuildFindsHeadGone(/^Local/);

      await waitFor(() => expect(warning()).toContain('its 3 unposted drafts'));
      expect(warning()).toContain(
        'Starting over closes this session: its 3 unposted drafts, its agent results and its map are lost.',
      );
      expect(warning()).not.toContain('Posted and discarded');
    });

    it('with no unposted drafts the warning leaves the drafts out', async () => {
      const settled = mix.filter((d) => d.state !== 'suggested' && d.state !== 'accepted');
      stubHeadGone({ more: { 'GET /api/sessions/1/drafts': draftsAre(settled) } });
      await rebuildFindsHeadGone();

      await waitFor(() =>
        expect(warning()).toContain(
          'Starting over closes this session: its agent results and its map are not carried over.',
        ),
      );
      expect(warning()).not.toMatch(/unposted/);
    });

    it('one unposted draft reads "1 unposted draft"', async () => {
      stubHeadGone({ more: { 'GET /api/sessions/1/drafts': draftsAre([aDraft()]) } });
      await rebuildFindsHeadGone();

      await waitFor(() => expect(warning()).toContain('its 1 unposted draft,'));
    });

    it('drafts that fail to load leave the number out and still offer Start over', async () => {
      stubHeadGone({
        more: { 'GET /api/sessions/1/drafts': () => new Response('boom', { status: 500 }) },
      });
      const startOver = await rebuildFindsHeadGone();

      await waitFor(() =>
        expect(warning()).toContain('its unposted drafts, its agent results and its map'),
      );
      expect(warning()).not.toMatch(/\d unposted/);
      expect(startOver.hasAttribute('disabled')).toBe(false);
    });

    it('Back from the warning closes nothing', async () => {
      const fetchMock = stubHeadGone();
      await rebuildFindsHeadGone();
      await userEvent.click(screen.getByRole('button', { name: '← Back' }));

      expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
      expect(closeRequests(fetchMock)).toEqual([]);
      expect(postedSession(fetchMock)).toEqual([]);
    });

    it('Back while the old session is closing still starts over, without opening the new session', async () => {
      const close = heldResponse();
      const fetchMock = stubHeadGone({ held: { 'POST /api/sessions/1/close': close } });
      await userEvent.click(await rebuildFindsHeadGone());
      await userEvent.click(screen.getByRole('button', { name: '← Back' }));
      await screen.findByRole('heading', { name: 'other' });
      expect(postedSession(fetchMock)).toEqual([]);

      await close.answer({ ...broken, status: 'closed' });

      expect(postedSession(fetchMock)).toEqual([{ repo: '/dev/other', pr: 7 }]);
      expect(screen.getByRole('heading', { name: 'other' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull();
    });

    it('a session started over after Back does not open itself', async () => {
      const creation = heldResponse();
      const fetchMock = stubHeadGone({ held: { 'POST /api/sessions': creation } });
      await userEvent.click(await rebuildFindsHeadGone());
      await waitFor(() => expect(postedSession(fetchMock)).toHaveLength(1));
      await userEvent.click(screen.getByRole('button', { name: '← Back' }));
      await screen.findByRole('heading', { name: 'other' });

      await creation.answer({ ...session, id: 2 });

      expect(screen.getByRole('heading', { name: 'other' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull();
    });

    it('Back says the session stays open, except once Start over has begun', async () => {
      const close = heldResponse();
      stubHeadGone({ held: { 'POST /api/sessions/1/close': close } });
      const startOver = await rebuildFindsHeadGone();
      const tooltip = () => screen.getByRole('button', { name: '← Back' }).getAttribute('title');
      expect(tooltip()).toMatch(/^Leave this session open/);

      await userEvent.click(startOver);
      expect(tooltip()).toBeNull();

      await close.answer({ error: 'disk full' }, 500);
      expect(screen.getByRole('alert').textContent).toContain('disk full');
      expect(tooltip()).toMatch(/^Leave this session open/);
    });
  });
});

describe('open sessions stay current (#160)', () => {
  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState');
  });

  function becomes(state: DocumentVisibilityState) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    fireEvent(document, new Event('visibilitychange'));
  }

  const openSessions = () => screen.queryByRole('list', { name: 'Open sessions' });

  it('a session closed in another tab leaves Open sessions when you come back to the tab', async () => {
    stubApi({
      more: {
        'GET /api/sessions': answersInTurn(
          () => Response.json([session]),
          () => Response.json([]),
        ),
      },
    });
    render(<App />);
    await screen.findByRole('list', { name: 'Open sessions' });

    fireEvent.focus(window);

    await waitFor(() => expect(openSessions()).toBeNull());
  });

  it("a local session closed in another tab leaves its repo page's open reviews", async () => {
    const local = {
      ...session,
      kind: 'local' as const,
      prNumber: 0,
      title: 'Local changes on main',
      baseRef: 'origin/main',
    };
    stubApi({
      polls: [local],
      more: {
        'GET /api/sessions': answersInTurn(
          () => Response.json([local]),
          () => Response.json([]),
        ),
      },
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: /^other/ }));
    await screen.findByRole('list', { name: 'Open reviews of your changes' });

    fireEvent.focus(window);

    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Open reviews of your changes' })).toBeNull(),
    );
  });

  it('the tab becoming visible refreshes the list, and becoming hidden does not', async () => {
    const fetchMock = stubApi({
      more: {
        'GET /api/sessions': answersInTurn(
          () => Response.json([session]),
          () => Response.json([]),
        ),
      },
    });
    render(<App />);
    await screen.findByRole('list', { name: 'Open sessions' });

    becomes('hidden');
    await settle();
    expect(requests(fetchMock, '/api/sessions')).toBe(1);
    expect(openSessions()).toBeTruthy();

    becomes('visible');

    await waitFor(() => expect(openSessions()).toBeNull());
    expect(requests(fetchMock, '/api/sessions')).toBe(2);
  });

  it('a slow older answer landing after a newer one does not bring a closed session back', async () => {
    const slow = heldResponse();
    stubApi({
      more: {
        'GET /api/sessions': answersInTurn(
          () => Response.json([session]),
          () => slow.response,
          () => Response.json([]),
        ),
      },
    });
    render(<App />);
    await screen.findByRole('list', { name: 'Open sessions' });

    fireEvent.focus(window);
    fireEvent.focus(window);
    await waitFor(() => expect(openSessions()).toBeNull());
    await slow.answer([session]);

    expect(openSessions()).toBeNull();
  });

  it('coming back to the tab refreshes the open sessions only, not the repos', async () => {
    const fetchMock = stubApi({ sessions: [session] });
    render(<App />);
    await screen.findByRole('list', { name: 'Open sessions' });
    await waitFor(() => expect(requests(fetchMock, '/api/repos')).toBe(1));

    fireEvent.focus(window);

    await waitFor(() => expect(requests(fetchMock, '/api/sessions')).toBe(2));
    expect(requests(fetchMock, '/api/repos')).toBe(1);
  });

  it('a failed refresh says so, and the next one that works clears it', async () => {
    stubApi({
      more: {
        'GET /api/sessions': answersInTurn(
          () => Response.json([session]),
          () => Response.json({ error: 'database locked' }, { status: 500 }),
          () => Response.json([]),
        ),
      },
    });
    render(<App />);
    await screen.findByRole('list', { name: 'Open sessions' });

    fireEvent.focus(window);
    await expectAlert('Could not list the open sessions: database locked');

    fireEvent.focus(window);

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(openSessions()).toBeNull();
  });

  it('clicking a PR card closed elsewhere says so and starts nothing', async () => {
    const fetchMock = stubApi({
      polls: [{ ...session, status: 'closed' }],
      more: {
        'GET /api/sessions': answersInTurn(
          () => Response.json([session]),
          () => Response.json([]),
        ),
      },
    });
    render(<App />);

    await resume(/^PR #7 Add feature/);

    await expectAlert('Session 1 was closed.');
    expect(postedSession(fetchMock)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'All repos' }));
    await screen.findByRole('heading', { name: 'Pick a repo' });
    await waitFor(() => expect(openSessions()).toBeNull());
  });

  it('clicking a PR card for a session that no longer exists says so and starts nothing', async () => {
    const fetchMock = stubApi({
      sessions: [session],
      more: { 'GET /api/sessions/1': () => new Response('not found', { status: 404 }) },
    });
    render(<App />);

    await resume(/^PR #7 Add feature/);

    await expectAlert('There is no session 1.');
    expect(postedSession(fetchMock)).toEqual([]);
  });

  it('clicking a PR card still opens it on the server when its state cannot be read', async () => {
    const fetchMock = stubApi({
      sessions: [session],
      more: {
        'GET /api/sessions/1': answersInTurn(
          () => Response.json({ error: 'database locked' }, { status: 500 }),
          () => Response.json(session),
        ),
      },
    });
    render(<App />);

    await resume(/^PR #7 Add feature/);

    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expect(postedSession(fetchMock)).toEqual([{ repo: session.repo, pr: 7 }]);
  });

  it("a slow check of an earlier card does not override a later card's session", async () => {
    const other = { ...session, id: 2, prNumber: 8, title: 'Fix bug' };
    const check = heldResponse();
    stubApi({
      sessions: [session, other],
      held: { 'GET /api/sessions/1': check },
      more: { 'GET /api/sessions/2': () => Response.json(other) },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await resume(/^PR #8 Fix bug/);
    expect(await screen.findByRole('heading', { name: '#8 Fix bug' })).toBeTruthy();

    await check.answer({ ...session, status: 'closed' });

    expect(screen.getByRole('heading', { name: '#8 Fix bug' })).toBeTruthy();
    expect(screen.queryByText('Session 1 was closed.')).toBeNull();
    expect(window.location.hash).toBe('#/session/2');
  });
});

function reload() {
  cleanup();
  render(<App />);
}

const browserBack = () => moveHistory(() => window.history.back());

const browserForward = () => moveHistory(() => window.history.forward());

const expectAlert = (says: string) =>
  waitFor(() => expect(screen.getByRole('alert').textContent).toBe(says));

describe('URLs', () => {
  it("a repo's page has a URL: a reload stays on it", async () => {
    stubApi();
    render(<App />);
    await pickRepo();
    await screen.findByRole('heading', { name: 'other' });
    expect(window.location.hash).toBe(`#/repo/${encodeURIComponent('/dev/other')}`);

    reload();

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /#7 Add feature/ })).toBeTruthy();
  });

  it("a repo's address opened before the repo list loads waits for it, then records the repo as opened once", async () => {
    window.history.replaceState(null, '', `#/repo/${encodeURIComponent('/dev/other')}`);
    const repos = heldResponse();
    const fetchMock = stubApi({ held: { 'GET /api/repos': repos } });
    render(<App />);

    expect(await screen.findByLabelText('Loading repo')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Pick a repo' })).toBeNull();

    await repos.answer([{ path: '/dev/other', name: 'other', lastOpened: null }]);
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    await screen.findByRole('button', { name: /#7 Add feature/ });
    expect(callsTo(fetchMock, '/api/repos/open').map(sentJson)).toEqual([{ path: '/dev/other' }]);
    expect(requests(fetchMock, `/api/repo-prs?repo=${encodeURIComponent('/dev/other')}`)).toBe(1);
  });

  it('a repo address not under the repo folders says so, and All repos replaces it', async () => {
    window.history.replaceState(null, '', '#/');
    window.history.pushState(null, '', `#/repo/${encodeURIComponent('/gone')}`);
    const before = window.history.length;
    const fetchMock = stubApi();
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Repo not available' })).toBeTruthy();
    await expectAlert("/gone isn't one of the repos in your repo folders.");
    expect(callsTo(fetchMock, '/api/repos/open')).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'All repos' }));
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(window.history).toHaveLength(before);
  });

  it.each<[string, string, Api, [string, ...string[]]]>([
    [
      'a repo not under the repo folders',
      `#/repo/${encodeURIComponent('/gone')}`,
      {},
      ['All repos'],
    ],
    [
      'a session that fails to load',
      '#/session/1',
      {
        more: {
          'GET /api/sessions/1': () => Response.json({ error: 'database locked' }, { status: 500 }),
        },
      },
      ['Retry', 'All repos'],
    ],
    [
      'a closed session',
      '#/session/1',
      { polls: [{ ...session, status: 'closed' }] },
      ['All repos', 'Back to other'],
    ],
  ])('the not-available page for %s puts its buttons in one row', async (_, hash, api, names) => {
    window.history.replaceState(null, '', hash);
    stubApi(api);
    render(<App />);

    const first = await screen.findByRole('button', { name: names[0] });
    const row = first.parentElement;
    expect(row?.className).toBe('row');
    expect(row?.textContent).toBe(names.join(''));
    expect([...(row?.children ?? [])].map((b) => b.textContent)).toEqual(names);
  });

  it.each([
    ['session', '#/session/99', 'There is no session 99.'],
    [
      'repo',
      `#/repo/${encodeURIComponent('/tmp/not-a-repo')}`,
      "/tmp/not-a-repo isn't one of the repos in your repo folders.",
    ],
  ])(
    'a dead %s address keeps the review-fox header and says what was asked for',
    async (_, hash, says) => {
      window.history.replaceState(null, '', hash);
      stubApi();
      render(<App />);

      await expectAlert(says);
      expect(
        screen.getByText('review-fox').closest('.brand')?.querySelector('[data-fox="face"]') ??
          null,
      ).not.toBeNull();
    },
  );

  it.each([
    ['a missing folder inside the repo folders', '/dev/nothere'],
    ['the repo folder itself', '/dev'],
  ])('a repo address for %s says it is not one of the repos', async (_, path) => {
    window.history.replaceState(null, '', `#/repo/${encodeURIComponent(path)}`);
    stubApi();
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Repo not available' })).toBeTruthy();
    await expectAlert(`${path} isn't one of the repos in your repo folders.`);
  });

  it('a repo address with a trailing slash opens that repo', async () => {
    window.history.replaceState(null, '', `#/repo/${encodeURIComponent('/dev/other/')}`);
    const fetchMock = stubApi();
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(callsTo(fetchMock, '/api/repos/open').map(sentJson)).toEqual([{ path: '/dev/other' }]);
  });

  it.each([
    '#/repo/%',
    '#/%%%',
    '#/frobnicate',
    '#/repo/%E0%A4%A',
    '#/repo/',
    '#/session/18/garbage',
    '#/foo/bar',
  ])(
    'an address review-fox cannot read, %s, says so, keeps the address, and All repos goes home',
    async (hash) => {
      window.history.replaceState(null, '', '#/');
      window.history.pushState(null, '', hash);
      const before = window.history.length;
      stubApi();
      render(<App />);

      expect(await screen.findByRole('heading', { name: 'Page not available' })).toBeTruthy();
      await expectAlert(`review-fox can't read the address ${hash}.`);
      expect(window.location.hash).toBe(hash);
      expect(window.history).toHaveLength(before);

      await userEvent.click(screen.getByRole('button', { name: 'All repos' }));
      expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    },
  );

  it('the address "#/" is the repo list', async () => {
    window.history.replaceState(null, '', '#/');
    stubApi();
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(window.location.hash).toBe('#/');
  });

  it('a repo address whose repo list fails says why, keeps the address, and Retry opens the repo', async () => {
    const address = `#/repo/${encodeURIComponent('/dev/other')}`;
    window.history.replaceState(null, '', address);
    let down = true;
    stubApi({
      repos: () =>
        down
          ? Response.json({ error: 'EACCES' }, { status: 500 })
          : Response.json([{ path: '/dev/other', name: 'other', lastOpened: null }]),
    });
    render(<App />);

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Could not list repos'),
    );
    expect(window.location.hash).toBe(address);

    down = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(window.location.hash).toBe(address);
  });

  it('a reload while a session is being created shows the repo page, and home lists the session once it is ready', async () => {
    let open: Session[] = [];
    stubApi({
      created: [creating],
      held: { 'GET /api/sessions/1': heldResponse() },
      more: { 'GET /api/sessions': () => Response.json(open) },
    });
    render(<App />);
    await pickRepo();
    await startReview();
    await screen.findByRole('list', { name: 'Creating workspace' });
    const address = window.location.hash;
    open = [session];

    reload();

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Creating workspace' })).toBeNull();
    expect(window.location.hash).toBe(address);
    await userEvent.click(screen.getByRole('button', { name: '← All repos' }));
    const list = await screen.findByRole('list', { name: 'Open sessions' });
    expect(within(list).getByRole('button', { name: /^PR #7 Add feature/ })).toBeTruthy();
  });

  it('a repo path with spaces, +, &, # and non-ASCII survives a reload of its address', async () => {
    const path = '/dev/my repo+c++ & #1 café';
    stubApi({
      repos: () => Response.json([{ path, name: 'my repo+c++ & #1 café', lastOpened: null }]),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: /my repo/ }));
    await screen.findByRole('heading', { name: 'my repo+c++ & #1 café' });

    reload();

    expect(await screen.findByRole('heading', { name: 'my repo+c++ & #1 café' })).toBeTruthy();
    expect(screen.getByText(path)).toBeTruthy();
  });

  it('arriving at a repo by browser Back or Forward records it as opened, once each time', async () => {
    const fetchMock = stubApi();
    const opened = () => callsTo(fetchMock, '/api/repos/open').length;
    render(<App />);
    await pickRepo();
    await screen.findByRole('heading', { name: 'other' });
    await userEvent.click(screen.getByRole('button', { name: '← All repos' }));
    await screen.findByRole('heading', { name: 'Pick a repo' });
    expect(opened()).toBe(1);

    await browserBack();
    await screen.findByRole('heading', { name: 'other' });
    await screen.findByRole('button', { name: /#7 Add feature/ });
    expect(callsTo(fetchMock, '/api/repos/open').map(sentJson)).toEqual([
      { path: '/dev/other' },
      { path: '/dev/other' },
    ]);

    await browserBack();
    await screen.findByRole('heading', { name: 'Pick a repo' });
    await browserForward();
    await screen.findByRole('button', { name: /#7 Add feature/ });
    expect(opened()).toBe(3);
  });

  it("a repo's page lists its open reviews of local changes, and opens one", async () => {
    const local = {
      ...session,
      kind: 'local' as const,
      prNumber: 0,
      title: 'Local changes on main',
      baseRef: 'origin/main',
    };
    stubApi({ sessions: [local], polls: [local] });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: /^other/ }));

    const open = await screen.findByRole('list', { name: 'Open reviews of your changes' });
    await userEvent.click(within(open).getByRole('button', { name: /Local changes on main/ }));

    expect(await screen.findByRole('heading', { name: /Local changes on main/ })).toBeTruthy();
    expect(window.location.hash).toBe('#/session/1');
  });

  it('two local reviews of one repo name their bases on the home cards and in the tab title', async () => {
    const local = {
      ...session,
      kind: 'local' as const,
      prNumber: 0,
      title: 'Local changes on main',
      baseRef: 'origin/main',
    };
    stubApi({ sessions: [local, { ...local, id: 2, baseRef: 'release' }], polls: [local] });
    render(<App />);

    const open = await screen.findByRole('list', { name: 'Open sessions' });
    expect(
      within(open).getByRole('button', {
        name: 'Local Local changes on main against release other',
      }),
    ).toBeTruthy();
    await userEvent.click(
      within(open).getByRole('button', {
        name: 'Local Local changes on main against origin/main other',
      }),
    );
    await screen.findByRole('heading', { name: 'Local changes on main against origin/main' });

    await waitFor(() =>
      expect(document.title).toBe('Local changes on main against origin/main · other'),
    );
  });

  it('a local review against the branch it is on leaves the base out of its title', async () => {
    const local = {
      ...session,
      kind: 'local' as const,
      prNumber: 0,
      title: 'Local changes on master',
      baseRef: 'master',
    };
    stubApi({ sessions: [local], polls: [local] });
    render(<App />);

    const open = await screen.findByRole('list', { name: 'Open sessions' });
    await userEvent.click(
      within(open).getByRole('button', { name: 'Local Local changes on master other' }),
    );
    await screen.findByRole('heading', { name: 'Local changes on master' });

    await waitFor(() => expect(document.title).toBe('Local changes on master · other'));
  });

  it("the tab title on a repo's page is the repo's folder name, not its path", async () => {
    stubApi();
    render(<App />);
    await pickRepo();
    await screen.findByRole('heading', { name: 'other' });

    await waitFor(() => expect(document.title).toBe('other'));
  });

  it("the tab title in a PR session is the PR's number and title, then the repo's folder name", async () => {
    stubApi({ sessions: [session] });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await screen.findByRole('heading', { name: '#7 Add feature' });

    await waitFor(() => expect(document.title).toBe('#7 Add feature · other'));
  });

  it("the tab title in a local session is its title, then the repo's folder name", async () => {
    window.history.replaceState(null, '', '#/session/1');
    const local = { ...session, kind: 'local' as const, prNumber: 0, title: 'Local changes' };
    stubApi({ polls: [local] });
    render(<App />);
    await screen.findByRole('heading', { name: 'Local changes' });

    await waitFor(() => expect(document.title).toBe('Local changes · other'));
  });

  it('the tab title at home is review-fox', async () => {
    document.title = 'stale';
    stubApi();
    render(<App />);
    await screen.findByRole('heading', { name: 'Pick a repo' });

    expect(document.title).toBe('review-fox');
  });

  it('the tab title is review-fox while a session address is loading', async () => {
    document.title = 'stale';
    window.history.replaceState(null, '', '#/session/1');
    stubApi({ held: { 'GET /api/sessions/1': heldResponse() } });
    render(<App />);
    await screen.findByLabelText('Loading session');

    expect(document.title).toBe('review-fox');
  });

  it('the tab title is review-fox on the "Session not available" screen', async () => {
    document.title = 'stale';
    window.history.replaceState(null, '', '#/session/99');
    stubApi();
    render(<App />);
    await screen.findByRole('alert');

    expect(document.title).toBe('review-fox');
  });

  it('the tab title is review-fox while a repo address is loading and on its "Repo not available" screen', async () => {
    document.title = 'stale';
    window.history.replaceState(null, '', `#/repo/${encodeURIComponent('/dev/other')}`);
    const repos = heldResponse();
    stubApi({ held: { 'GET /api/repos': repos } });
    render(<App />);
    await screen.findByLabelText('Loading repo');
    expect(document.title).toBe('review-fox');

    await moveHistory(() => {
      window.location.hash = `#/repo/${encodeURIComponent('/gone')}`;
    });
    await repos.answer([{ path: '/dev/other', name: 'other', lastOpened: null }]);
    await screen.findByRole('heading', { name: 'Repo not available' });
    expect(document.title).toBe('review-fox');
  });

  it('the tab title is review-fox again after leaving a session for home', async () => {
    stubApi({ sessions: [session] });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await screen.findByRole('heading', { name: '#7 Add feature' });

    await browserBack();
    await screen.findByRole('heading', { name: 'Pick a repo' });

    await waitFor(() => expect(document.title).toBe('review-fox'));
  });

  it('a session has a URL: a reload, or opening it directly, opens that session', async () => {
    const fetchMock = stubApi({ sessions: [session] });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await screen.findByRole('heading', { name: '#7 Add feature' });
    expect(window.location.hash).toBe('#/session/1');
    const loads = requests(fetchMock, '/api/sessions/1');

    reload();

    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expect(requests(fetchMock, '/api/sessions/1')).toBe(loads + 1);
  });

  it('Back goes to the previous screen in the app: from a session to its repo, then home', async () => {
    stubApi();
    render(<App />);
    await pickRepo();
    await startReview();
    await screen.findByRole('heading', { name: '#7 Add feature' });

    await browserBack();
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();

    await browserBack();
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it('browser Back to home reloads its lists, and Forward returns to the repo and the session', async () => {
    let open: Session[] = [];
    const fetchMock = stubApi({ more: { 'GET /api/sessions': () => Response.json(open) } });
    render(<App />);
    await pickRepo();
    await startReview();
    await screen.findByRole('heading', { name: '#7 Add feature' });
    open = [session];

    await browserBack();
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    const loads = requests(fetchMock, '/api/sessions');

    await browserBack();
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    const list = await screen.findByRole('list', { name: 'Open sessions' });
    expect(within(list).getByRole('button', { name: /^PR #7 Add feature/ })).toBeTruthy();
    expect(requests(fetchMock, '/api/sessions')).toBe(loads + 1);

    await browserForward();
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();

    await browserForward();
    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
  });

  it('Close steps back to the repo the session was opened from, so browser Back goes home', async () => {
    stubApi();
    render(<App />);
    await pickRepo();
    await startReview();
    await screen.findByRole('heading', { name: '#7 Add feature' });
    const length = window.history.length;

    await userEvent.click(screen.getByRole('button', { name: 'Close session' }));
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(window.history).toHaveLength(length);

    await browserBack();
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it('Close after a reload of a session opened from a repo still goes to that repo', async () => {
    stubApi();
    render(<App />);
    await pickRepo();
    await startReview();
    await screen.findByRole('heading', { name: '#7 Add feature' });

    reload();
    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(window.location.hash).toBe(`#/repo/${encodeURIComponent('/dev/other')}`);
  });

  it.each([
    ['no', null],
    ['a text', 'junk'],
    ['a numeric', { from: 7, back: true }],
    ['a session', { from: '#/session/2', back: true }],
    ['an undecodable', { from: '#/repo/%E0', back: true }],
    ['a non-boolean back', { from: '#/repo/x', back: 'yes' }],
  ])('Close with %s history state goes home', async (_, state) => {
    window.history.replaceState(state, '', '#/session/1');
    stubApi();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));

    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(window.location.hash).toBe('#/');
  });

  it("a reloaded session that is left with Back in the app goes to its repo's page", async () => {
    window.history.replaceState(null, '', '#/session/1');
    stubApi();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: '← Back' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(window.location.hash).toBe(`#/repo/${encodeURIComponent('/dev/other')}`);
  });

  it("Back in the app adds the repo's page to the history: browser Back returns to the session", async () => {
    stubApi({ sessions: [session] });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: '← Back' }));
    await screen.findByRole('heading', { name: 'other' });

    await browserBack();
    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();

    await browserBack();
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it.each([
    ['an unknown', '#/session/99', 'There is no session 99.'],
    ['a closed', '#/session/1', 'Session 1 was closed.'],
  ])('%s session URL says so plainly and offers the repo list', async (_, hash, says) => {
    window.history.replaceState(null, '', hash);
    stubApi({ polls: [{ ...session, status: 'closed' }] });
    render(<App />);

    await expectAlert(says);
    await userEvent.click(screen.getByRole('button', { name: 'All repos' }));
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it.each([
    ['closed', 'Session 1 was closed.'],
    ['failed', "Session 1 isn't open."],
    ['creating', "Session 1 isn't open."],
  ] as const)(
    'a %s session URL with a missing workspace says why and never offers to recreate it',
    async (status, says) => {
      window.history.replaceState(null, '', '#/session/1');
      const fetchMock = stubApi({ polls: [{ ...broken, status }] });
      render(<App />);

      await expectAlert(says);
      expect(screen.queryByRole('button', { name: /Rebuild workspace/ })).toBeNull();
      expect(closeRequests(fetchMock)).toEqual([]);
    },
  );

  it('the settings gear stays off the page while a session URL loads', async () => {
    window.history.replaceState(null, '', '#/session/1');
    const poll = heldResponse();
    stubApi({ held: { 'GET /api/sessions/1': poll } });
    render(<App />);

    await screen.findByLabelText('Loading session');
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();

    await poll.answer(session);
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
  });

  it('the reason a session URL is dead goes into a live region that was already on the page', async () => {
    window.history.replaceState(null, '', '#/session/1');
    const poll = heldResponse();
    stubApi({ held: { 'GET /api/sessions/1': poll } });
    render(<App />);

    const live = await screen.findByRole('alert');
    expect(live.textContent).toBe('');

    await poll.answer({ error: 'not found' }, 404);
    expect(screen.getByRole('alert')).toBe(live);
    expect(live.textContent).toBe('There is no session 1.');
  });

  it('the reason a repo URL is dead goes into a live region that was already on the page', async () => {
    window.history.replaceState(null, '', `#/repo/${encodeURIComponent('/gone')}`);
    const repos = heldResponse();
    stubApi({ held: { 'GET /api/repos': repos } });
    render(<App />);

    const live = await screen.findByRole('alert');
    expect(live.textContent).toBe('');

    await repos.answer([{ path: '/dev/other', name: 'other', lastOpened: null }]);
    await screen.findByRole('heading', { name: 'Repo not available' });
    expect(screen.getByRole('alert')).toBe(live);
    await expectAlert("/gone isn't one of the repos in your repo folders.");
  });

  it.each([
    ['a malformed session id', '#/session/abc', 'There is no such session.'],
    [
      'a repo not under the repo folders',
      `#/repo/${encodeURIComponent('/gone')}`,
      "/gone isn't one of the repos in your repo folders.",
    ],
  ])(
    'the reason %s is dead arrives in a live region already on the page',
    async (_, hash, says) => {
      window.history.replaceState(null, '', hash);
      const changes: MutationRecord[] = [];
      const observer = new MutationObserver((records) => {
        changes.push(...records);
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      stubApi();
      render(<App />);

      const live = await screen.findByRole('alert');
      await waitFor(() => expect(live.textContent).toBe(says));
      changes.push(...observer.takeRecords());
      observer.disconnect();
      expect(changes.some((change) => change.target === live)).toBe(true);
    },
  );

  it('All repos from a dead session URL replaces it, so browser Back skips it', async () => {
    window.history.replaceState(null, '', `#/repo/${encodeURIComponent('/dev/other')}`);
    window.history.pushState(null, '', '#/session/99');
    const before = window.history.length;
    stubApi();
    render(<App />);

    await userEvent.click(await screen.findByRole('button', { name: 'All repos' }));
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(window.history).toHaveLength(before);

    await browserBack();
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
  });

  it("a closed session's address offers its repo, and that button replaces the address with the repo page", async () => {
    window.history.replaceState(null, '', '#/');
    window.history.pushState(null, '', '#/session/1');
    const before = window.history.length;
    stubApi({ polls: [{ ...session, status: 'closed' }] });
    render(<App />);

    await expectAlert('Session 1 was closed.');
    expect(screen.getByRole('button', { name: 'All repos' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Back to other' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(window.location.hash).toBe(`#/repo/${encodeURIComponent('/dev/other')}`);
    expect(window.history).toHaveLength(before);

    await browserBack();
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(screen.queryByText('Session 1 was closed.')).toBeNull();
  });

  it.each([
    ['an unknown session', '#/session/99', 'There is no session 99.'],
    ['a session that fails to load', '#/session/1', 'Could not load session 1: database locked'],
    ['a malformed session id', '#/session/abc', 'There is no such session.'],
  ])('%s offers only the repo list, no repo', async (_, hash, says) => {
    window.history.replaceState(null, '', hash);
    stubApi({
      more: {
        'GET /api/sessions/1': () => Response.json({ error: 'database locked' }, { status: 500 }),
      },
    });
    render(<App />);

    await expectAlert(says);
    expect(screen.getByRole('button', { name: 'All repos' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
  });

  it('a session URL that fails to load says why, keeps the address, and Retry opens the session', async () => {
    window.history.replaceState(null, '', '#/session/1');
    let down = true;
    stubApi({
      more: {
        'GET /api/sessions/1': () =>
          down
            ? Response.json({ error: 'database locked' }, { status: 500 })
            : Response.json(session),
      },
    });
    render(<App />);

    await expectAlert('Could not load session 1: database locked');
    expect(window.location.hash).toBe('#/session/1');

    down = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expect(window.location.hash).toBe('#/session/1');
  });

  it.each(['abc', '12abc', '0', '1.5', '-1', '007', '', '9007199254740993'])(
    'a session URL with the id "%s" says there is no such session and asks the server nothing',
    async (id) => {
      window.history.replaceState(null, '', `#/session/${id}`);
      const fetchMock = stubApi();
      render(<App />);

      await expectAlert('There is no such session.');
      expect(callsTo(fetchMock, /^\/api\/sessions\//, 'GET')).toEqual([]);
    },
  );

  it('browser Back to a session closed from its card since says it was closed', async () => {
    let closed = false;
    stubApi({
      sessions: [session],
      more: {
        'GET /api/sessions/1': () =>
          Response.json({ ...session, status: closed ? 'closed' : 'open' }),
        'GET /api/sessions/1/close-check': () =>
          Response.json({ unsentDrafts: 0, runningAgents: [] }),
        'POST /api/sessions/1/close': () => {
          closed = true;
          return Response.json({ ...session, status: 'closed' });
        },
      },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: '← Back' }));
    await userEvent.click(await screen.findByRole('button', { name: '← All repos' }));
    const open = await screen.findByRole('list', { name: 'Open sessions' });
    await userEvent.click(
      within(open).getByRole('button', { name: 'Close session #7 Add feature' }),
    );
    await userEvent.click(await within(open).findByRole('button', { name: 'Close session' }));
    await waitFor(() => expect(closed).toBe(true));

    await browserBack();
    await screen.findByRole('heading', { name: 'other' });
    await browserBack();

    await expectAlert('Session 1 was closed.');
    expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull();
  });

  it("jumping straight from one session to another shows the other's own data", async () => {
    const other = { ...session, id: 2, prNumber: 8, title: 'Fix bug' };
    const fetchMock = stubApi({
      sessions: [session, other],
      prs: () =>
        Response.json(aRepoPrs({ requested: [aPr(), aPr({ number: 8, title: 'Fix bug' })] })),
      more: { 'GET /api/sessions/2': () => Response.json(other) },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await userEvent.click(await screen.findByRole('button', { name: '← Back' }));
    await userEvent.click(await screen.findByRole('button', { name: /#8 Fix bug/ }));
    expect(await screen.findByRole('heading', { name: '#8 Fix bug' })).toBeTruthy();
    const drafts = callsTo(fetchMock, '/api/sessions/1/drafts', 'GET').length;

    await moveHistory(() => window.history.go(-2));

    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expect(window.location.hash).toBe('#/session/1');
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/sessions/1/drafts', 'GET').length).toBeGreaterThan(drafts),
    );
  });

  it('Forward to a session closed since says it was closed', async () => {
    stubApi({ polls: [{ ...session, status: 'closed' }] });
    render(<App />);
    await pickRepo();
    await startReview();
    await userEvent.click(await screen.findByRole('button', { name: 'Close session' }));
    await screen.findByRole('heading', { name: 'other' });

    await browserForward();

    await expectAlert('Session 1 was closed.');
  });

  it('a session closed in another tab says it was closed', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    let closed = false;
    stubApi({
      sessions: [session],
      more: {
        'GET /api/sessions/1': () =>
          Response.json({ ...session, status: closed ? 'closed' : 'open' }),
      },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await screen.findByRole('heading', { name: '#7 Add feature' });

    closed = true;
    FakeEventSource.all.emit('closed', null);

    await expectAlert('Session 1 was closed.');
    expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull();
    expect(window.location.hash).toBe('#/session/1');
  });

  it('a session the list still shows open says it was closed when its stream says so on connect', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    let closed = false;
    stubApi({
      sessions: [session],
      more: {
        'GET /api/sessions/1': () =>
          Response.json({ ...session, status: closed ? 'closed' : 'open' }),
      },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await screen.findByRole('heading', { name: '#7 Add feature' });

    closed = true;
    FakeEventSource.all.emit('runs', []);
    FakeEventSource.all.emit('closed', null);

    await expectAlert('Session 1 was closed.');
  });

  it('closing a session here still returns to the picker when the closed event comes first', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    const close = heldResponse();
    let closed = false;
    stubApi({
      sessions: [session],
      held: { 'POST /api/sessions/1/close': close },
      more: {
        'GET /api/sessions/1': () =>
          Response.json({ ...session, status: closed ? 'closed' : 'open' }),
      },
    });
    render(<App />);
    await resume(/^PR #7 Add feature/);
    const closeButton = await screen.findByRole('button', { name: 'Close session' });
    closed = true;
    await userEvent.click(closeButton);

    FakeEventSource.all.emit('closed', null);
    await settle();
    expect(screen.queryByRole('heading', { name: 'Session not available' })).toBeNull();
    await close.answer({ ...session, status: 'closed' });

    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  describe('the full-screen code view', () => {
    const files = [aChangedFileAt('src/app.ts', 30), aChangedFileAt('src/b.ts', 118)];
    const withFiles = () =>
      stubApi({
        sessions: [session],
        more: {
          'GET /api/sessions/1/files': () => Response.json(files),
          [`GET /api/sessions/1/diff?path=${encodeURIComponent('src/b.ts')}`]: () =>
            Response.json({ base: 'a', head: 'b', binary: false }),
          [`GET /api/sessions/1/diff?path=${encodeURIComponent('src/app.ts')}`]: () =>
            Response.json({ base: 'a', head: 'b', binary: false }),
        },
      });
    const codeView = () => screen.getByRole('button', { name: 'Code view' });
    const editor = () => screen.findByTestId('editor');

    it.each(['20', '1'])('opening its URL opens that file at that line: %s', async (line) => {
      window.history.replaceState(null, '', `#/session/1/code?file=src%2Fb.ts&line=${line}`);
      withFiles();
      render(<App />);

      expect((await editor()).dataset['path']).toBe('src/b.ts');
      expect((await editor()).dataset['reveal']).toBe(line);
      expect(codeView().getAttribute('aria-pressed')).toBe('true');
    });

    it('entering it writes its URL; a reload stays in it and Back leaves it', async () => {
      withFiles();
      render(<App />);
      await resume(/^PR #7 Add feature/);
      await waitFor(() => expect(codeView().hasAttribute('disabled')).toBe(false));

      await userEvent.click(codeView());
      expect((await editor()).dataset['reveal']).toBe('30');
      expect(window.location.hash).toBe('#/session/1/code?file=src%2Fapp.ts&line=30');

      reload();
      expect((await editor()).dataset['path']).toBe('src/app.ts');
      expect(codeView().getAttribute('aria-pressed')).toBe('true');

      await browserBack();
      await waitFor(() => expect(codeView().getAttribute('aria-pressed')).toBe('false'));
      expect(window.location.hash).toBe('#/session/1');
      expect(screen.getByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    });

    it("the tab title names the file on screen, then the session's title", async () => {
      withFiles();
      render(<App />);
      await resume(/^PR #7 Add feature/);
      await waitFor(() => expect(codeView().hasAttribute('disabled')).toBe(false));

      await userEvent.click(codeView());
      await editor();
      await waitFor(() => expect(document.title).toBe('app.ts · #7 Add feature · other'));

      await browserBack();
      await waitFor(() => expect(document.title).toBe('#7 Add feature · other'));
    });

    it('Next changed file opens the next file at its first change and writes that line', async () => {
      window.history.replaceState(null, '', '#/session/1/code?file=src%2Fapp.ts&line=5');
      withFiles();
      render(<App />);
      expect((await editor()).dataset['reveal']).toBe('5');

      await userEvent.click(screen.getByRole('button', { name: 'Next changed file' }));

      await waitFor(async () => expect((await editor()).dataset['path']).toBe('src/b.ts'));
      expect((await editor()).dataset['reveal']).toBe('118');
      expect(window.location.hash).toBe('#/session/1/code?file=src%2Fb.ts&line=118');

      reload();

      expect((await editor()).dataset['path']).toBe('src/b.ts');
      expect((await editor()).dataset['reveal']).toBe('118');
      expect(window.location.hash).toBe('#/session/1/code?file=src%2Fb.ts&line=118');
    });

    it('Previous changed file opens the previous file at its first change and writes that line', async () => {
      window.history.replaceState(null, '', '#/session/1/code?file=src%2Fb.ts&line=5');
      withFiles();
      render(<App />);
      expect((await editor()).dataset['reveal']).toBe('5');

      await userEvent.click(screen.getByRole('button', { name: 'Previous changed file' }));

      await waitFor(async () => expect((await editor()).dataset['path']).toBe('src/app.ts'));
      expect((await editor()).dataset['reveal']).toBe('30');
      expect(window.location.hash).toBe('#/session/1/code?file=src%2Fapp.ts&line=30');
    });

    const pickB = async () => {
      window.history.replaceState(null, '', '#/session/1/code?file=src%2Fapp.ts&line=5');
      withFiles();
      render(<App />);
      await editor();
      await userEvent.selectOptions(
        screen.getByRole('combobox', { name: 'Changed file' }),
        'src/b.ts',
      );
      await waitFor(async () => expect((await editor()).dataset['path']).toBe('src/b.ts'));
    };

    it('picking a changed file opens it at its first change and writes that line', async () => {
      await pickB();

      expect((await editor()).dataset['reveal']).toBe('118');
      expect(window.location.hash).toBe('#/session/1/code?file=src%2Fb.ts&line=118');
    });

    it('re-renders of the open file keep its one first-change reveal', async () => {
      await pickB();

      await userEvent.click(screen.getByRole('button', { name: 'Select lines 3–4' }));
      await userEvent.type(await screen.findByRole('textbox'), 'Hm');

      expect((await editor()).dataset['reveal']).toBe('118');
      expect((await editor()).dataset['reveals']).toBe('1');
    });
  });
});

describe('the session screen (#78)', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {};
  });
  const files = [aChangedFile({ path: 'src/app.ts' }), aChangedFile({ path: 'src/b.ts' })];
  const suggestions = [
    aDraft({ id: 1, line: 3, endLine: 3, body: '**First**\n\nOne.' }),
    aDraft({ id: 2, file: 'src/b.ts', line: 8, endLine: 8, body: '**Second**\n\nTwo.' }),
  ];
  const diagram = {
    runId: 4,
    createdAt: '2026-11-28T12:01:00.000Z',
    layout: { positions: {}, layers: {}, groups: {} },
    graph: {
      layers: [{ id: 'controller', label: 'Controllers' }],
      groups: [],
      nodes: [
        {
          id: 'app',
          label: 'App routes',
          kind: 'controller',
          layer: 'controller',
          files: ['src/app.ts'],
          changed: true,
        },
      ],
      edges: [],
    },
  };
  const tenLines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n');
  const diff = () => Response.json({ base: 'a', head: tenLines, binary: false });
  function withDrafts(
    more: Record<string, () => Response | Promise<Response>> = {},
    list = suggestions,
  ) {
    const drafts = list.map((d) => ({ ...d }));
    return stubApi({
      sessions: [session],
      more: {
        'GET /api/sessions/1/files': () => Response.json(files),
        'GET /api/sessions/1/drafts': () => Response.json(drafts),
        'GET /api/sessions/1/diagram': () => Response.json(diagram),
        'GET /api/sessions/1/diagram/chat': () => Response.json({ nodeIds: [] }),
        [`GET /api/sessions/1/diff?path=${encodeURIComponent('src/app.ts')}`]: diff,
        [`GET /api/sessions/1/diff?path=${encodeURIComponent('src/b.ts')}`]: diff,
        'PATCH /api/sessions/1/drafts/1': () => {
          const d = drafts[0];
          if (d) d.state = 'accepted';
          return Response.json(d);
        },
        ...more,
      },
    });
  }
  const open = async () => {
    render(<App />);
    await resume(/^PR #7 Add feature/);
    return screen.findByRole('list', { name: 'Draft queue' });
  };
  const main = () => screen.getByRole('main');
  const card = (title: string) =>
    within(screen.getByRole('list', { name: 'Draft queue' }))
      .getByRole('heading', { name: title })
      .closest('li');
  const switchTo = (name: 'Drafts' | 'Diagram') =>
    userEvent.click(
      within(screen.getByRole('group', { name: 'Show' })).getByRole('button', {
        name: (accessible) => accessible.startsWith(name),
      }),
    );

  it('fills the main area with the drafts list, its tabs and the Post footer; there is no side panel', async () => {
    withDrafts();
    const queue = await open();
    expect(main().contains(queue)).toBe(true);
    expect(within(main()).getByRole('button', { name: /Post review/ })).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'Drafts' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Drafts/ })).toEqual([
      within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: /^Drafts/ }),
    ]);
    expect(screen.getByRole('navigation', { name: 'Session' })).toBeTruthy();
  });

  it('Diagram shows the map in the main area; Drafts brings the list back with the same draft current', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    withDrafts();
    await open();
    await userEvent.click(
      within(card('Second') ?? document.body).getByRole('heading', { name: 'Second' }),
    );
    expect(card('Second')?.getAttribute('aria-current')).toBe('true');

    await switchTo('Diagram');
    FakeEventSource.all.emit('runs', [aRun({ id: 4, agentKey: 'cartographer', status: 'done' })]);
    expect(await screen.findByText('App routes', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Draft queue' })).toBeNull();

    await switchTo('Drafts');
    expect(card('Second')?.getAttribute('aria-current')).toBe('true');
  });

  it('the Diagram tab has a URL: a reload stays on it, and browser Back returns to Drafts', async () => {
    withDrafts();
    await open();
    await switchTo('Diagram');
    expect(window.location.hash).toBe('#/session/1/diagram');

    reload();
    await waitFor(() =>
      expect(
        within(screen.getByRole('group', { name: 'Show' }))
          .getByRole('button', { name: 'Diagram' })
          .getAttribute('aria-pressed'),
      ).toBe('true'),
    );
    expect(screen.queryByRole('list', { name: 'Draft queue' })).toBeNull();

    await browserBack();
    expect(await screen.findByRole('list', { name: 'Draft queue' })).toBeTruthy();
    expect(window.location.hash).toBe('#/session/1');
  });

  const expectAddress = (hash: string) => waitFor(() => expect(window.location.hash).toBe(hash));

  const leaveQuestion = () => screen.queryByRole('dialog', { name: 'Leave this screen?' });
  const answerLeave = async (answer: 'Leave' | 'Stay') =>
    userEvent.click(
      within(await screen.findByRole('dialog', { name: 'Leave this screen?' })).getByRole(
        'button',
        { name: answer },
      ),
    );

  async function editFirst(text: string) {
    withDrafts();
    await open();
    await userEvent.click(
      within(card('First') ?? document.body).getByRole('button', { name: 'Edit' }),
    );
    const box = screen.getByRole('textbox', { name: 'Edit draft' });
    await userEvent.clear(box);
    await userEvent.type(box, text);
  }

  it('browser Back with a draft being edited asks in the page, keeping the screen and the address until answered; Stay keeps them, the history and the text', async () => {
    await editFirst('keep me');
    const length = window.history.length;

    await browserBack();

    expect(await screen.findByRole('dialog', { name: 'Leave this screen?' })).toBeTruthy();
    await expectAddress('#/session/1');
    expect(screen.getByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    await answerLeave('Stay');
    await settle();

    expect(leaveQuestion()).toBeNull();
    expect(screen.getByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    await expectAddress('#/session/1');
    expect(window.history.length - length).toBe(0);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit draft' }).value).toBe(
      'keep me',
    );
  });

  it('browser Back answered Stay, then browser Back again, asks again', async () => {
    await editFirst('keep me');
    await browserBack();
    await answerLeave('Stay');
    await settle();
    expect(leaveQuestion()).toBeNull();

    await browserBack();

    expect(await screen.findByRole('dialog', { name: 'Leave this screen?' })).toBeTruthy();
    await answerLeave('Leave');
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it('a second browser Back while the question is open shows one question, and Leave goes back only one screen', async () => {
    await editFirst('keep me');
    await browserBack();
    await screen.findByRole('dialog', { name: 'Leave this screen?' });

    await browserBack();
    await settle();

    expect(screen.getAllByRole('dialog', { name: 'Leave this screen?' })).toHaveLength(1);
    await expectAddress('#/session/1');
    await answerLeave('Leave');
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(leaveQuestion()).toBeNull();
    await browserForward();
    await expectAddress('#/session/1');
  });

  it('← Back asked, then a browser Back while asked, answered Leave: one question, the repo page, and the history a single ← Back leaves', async () => {
    await editFirst('keep me');
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    await screen.findByRole('dialog', { name: 'Leave this screen?' });

    await browserBack();
    await settle();

    expect(screen.getAllByRole('dialog', { name: 'Leave this screen?' })).toHaveLength(1);
    await expectAddress('#/session/1');
    await answerLeave('Leave');
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    await settle();
    expect(leaveQuestion()).toBeNull();
    expect(screen.getByRole('heading', { name: 'other' })).toBeTruthy();
    await browserBack();
    await expectAddress('#/session/1');
    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
  });

  it('a draft edited and then dropped by a finished rerun leaves nothing held: leaving asks nothing and its kept text is forgotten', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    let list = suggestions;
    withDrafts({ 'GET /api/sessions/1/drafts': () => Response.json(list) });
    await open();
    await userEvent.click(
      within(card('First') ?? document.body).getByRole('button', { name: 'Edit' }),
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Edit draft' }), ' more');

    list = suggestions.filter((d) => d.id !== 1);
    FakeEventSource.all.emit('run', aRun({ id: 5, status: 'done' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Draft queue' })).queryByText('First'),
      ).toBeNull(),
    );
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(leaveQuestion()).toBeNull();
    expect(window.sessionStorage.getItem('review-fox.draftEdit.1.1')).toBeNull();
  });

  it('a draft edited and then posted leaves nothing held: leaving asks nothing and its kept text is forgotten', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    let list = suggestions;
    withDrafts({ 'GET /api/sessions/1/drafts': () => Response.json(list) });
    await open();
    await userEvent.click(
      within(card('First') ?? document.body).getByRole('button', { name: 'Edit' }),
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Edit draft' }), ' more');

    list = suggestions.map((d) => (d.id === 1 ? { ...d, state: 'posted' } : d));
    FakeEventSource.all.emit('run', aRun({ id: 5, status: 'done' }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Edit draft' })).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(leaveQuestion()).toBeNull();
    expect(window.sessionStorage.getItem('review-fox.draftEdit.1.1')).toBeNull();
  });

  it('a kept edit for a draft that is posted by the time the page reloads holds nothing: leaving asks nothing and it is forgotten', async () => {
    window.sessionStorage.setItem(
      'review-fox.draftEdit.1.1',
      JSON.stringify({ title: 'First', rest: 'One, edited.' }),
    );
    withDrafts(
      {},
      suggestions.map((d) => (d.id === 1 ? { ...d, state: 'posted' } : d)),
    );
    await open();
    await userEvent.click(screen.getByText('Posted (1)'));
    const posted = screen.getByRole('list', { name: 'Posted drafts' });
    await userEvent.click(within(posted).getByRole('heading', { name: /First/ }));
    expect(await within(posted).findByText('One.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));

    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(leaveQuestion()).toBeNull();
    expect(window.sessionStorage.getItem('review-fox.draftEdit.1.1')).toBeNull();
  });

  const clickDraft = (title: string) =>
    userEvent.click(within(card(title) ?? document.body).getByRole('heading', { name: title }));
  const codeUnder = (title: string) => within(card(title) ?? document.body).queryByTestId('editor');

  it('Back in the app with a draft being edited asks in the page; Stay keeps the screen and the text', async () => {
    await editFirst('keep me');

    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    await answerLeave('Stay');
    expect(leaveQuestion()).toBeNull();
    await expectAddress('#/session/1');
    expect(screen.getByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit draft' }).value).toBe(
      'keep me',
    );
  });

  it('Back in the app with only a draft’s fix edited asks in the page (#25)', async () => {
    withDrafts({}, [
      aDraft({ id: 1, line: 3, endLine: 3, body: '**First**\n\nOne.', suggestedFix: 'old()' }),
    ]);
    await open();
    await userEvent.click(
      within(card('First') ?? document.body).getByRole('button', { name: 'Edit' }),
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Edit suggested fix' }), ' + 1');

    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    await answerLeave('Stay');
    await expectAddress('#/session/1');
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit suggested fix' }).value,
    ).toBe('old() + 1');
  });

  it('after a cancelled browser Back, Back in the app answered Leave leaves without blocking unload, and browser Back from there asks nothing', async () => {
    await editFirst('keep me');
    await browserBack();
    await answerLeave('Stay');
    await expectAddress('#/session/1');

    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    await answerLeave('Leave');
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
    expect(unloadBlocked()).toBe(false);
    await browserBack();

    expect(await screen.findByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expect(leaveQuestion()).toBeNull();
  });

  const expectEditKept = () =>
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit draft' }).value).toBe(
      'keep me',
    );

  it('switching between Drafts and Diagram with a draft being edited asks nothing and keeps the edit; leaving the session still asks', async () => {
    await editFirst('keep me');

    await switchTo('Diagram');
    await expectAddress('#/session/1/diagram');
    await switchTo('Drafts');
    await expectAddress('#/session/1');

    expectEditKept();
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    expect(await screen.findByRole('dialog', { name: 'Leave this screen?' })).toBeTruthy();
  });

  async function commentUnderDraft() {
    withDrafts();
    await open();
    await clickDraft('First');
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–4' }),
      'Why?',
    );
  }

  it('switching to the diagram with a comment typed under a draft asks in the page; Stay keeps the drafts and the text', async () => {
    await commentUnderDraft();

    await switchTo('Diagram');
    await answerLeave('Stay');
    expect(leaveQuestion()).toBeNull();
    await expectAddress('#/session/1');
    expect(
      within(screen.getByRole('group', { name: 'Show' }))
        .getByRole('button', { name: /^Drafts/ })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'New draft on src/app.ts:3–4' })
        .value,
    ).toBe('Why?');
  });

  it('switching to the diagram with a comment typed under a draft goes to the diagram once you answer Leave', async () => {
    await commentUnderDraft();

    await switchTo('Diagram');
    await answerLeave('Leave');

    await expectAddress('#/session/1/diagram');
    expect(leaveQuestion()).toBeNull();
  });

  const tabPressed = (name: 'Drafts' | 'Diagram') =>
    within(screen.getByRole('group', { name: 'Show' }))
      .getByRole('button', { name: (accessible) => accessible.startsWith(name) })
      .getAttribute('aria-pressed');

  it('on the Diagram tab the header Back goes to Drafts and stays in the session', async () => {
    const fetchMock = withDrafts();
    await open();
    await switchTo('Diagram');
    await expectAddress('#/session/1/diagram');

    const back = screen.getByRole('button', { name: '← Drafts' });
    expect(back.getAttribute('title')).toBe('Go back to the drafts');
    await userEvent.click(back);

    expect(await screen.findByRole('list', { name: 'Draft queue' })).toBeTruthy();
    expect(tabPressed('Drafts')).toBe('true');
    await expectAddress('#/session/1');
    expect(screen.getByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expect(closeRequests(fetchMock)).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    expect(await screen.findByRole('heading', { name: 'other' })).toBeTruthy();
  });

  it('← Drafts from the Diagram tab with a draft being edited asks nothing and keeps the edit', async () => {
    await editFirst('keep me');
    await switchTo('Diagram');

    await userEvent.click(screen.getByRole('button', { name: '← Drafts' }));

    await expectAddress('#/session/1');
    expectEditKept();
  });

  it('← Drafts from the Diagram tab with a comment typed beside the map asks in the page; Stay keeps the diagram and the text, Leave goes to the drafts', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    withDrafts();
    await open();
    await switchTo('Diagram');
    FakeEventSource.all.emit('runs', [aRun({ id: 4, agentKey: 'cartographer', status: 'done' })]);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Open App routes' }, { timeout: 5000 }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    const comment = () =>
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'New draft on src/app.ts:3–4' });
    await userEvent.type(comment(), 'Why?');

    await userEvent.click(screen.getByRole('button', { name: '← Drafts' }));
    await answerLeave('Stay');

    expect(leaveQuestion()).toBeNull();
    await expectAddress('#/session/1/diagram');
    expect(tabPressed('Diagram')).toBe('true');
    expect(comment().value).toBe('Why?');

    await userEvent.click(screen.getByRole('button', { name: '← Drafts' }));
    await answerLeave('Leave');

    expect(await screen.findByRole('list', { name: 'Draft queue' })).toBeTruthy();
    await expectAddress('#/session/1');
  });

  it('full-screen code opened from the Diagram tab still goes back to the diagram', async () => {
    withDrafts();
    await open();
    await switchTo('Diagram');
    const codeView = screen.getByRole('button', { name: 'Code view' });
    await waitFor(() => expect(codeView.hasAttribute('disabled')).toBe(false));
    await userEvent.click(codeView);

    await userEvent.click(await screen.findByRole('button', { name: '← Back to diagram' }));

    expect(tabPressed('Diagram')).toBe('true');
    expect(screen.getByRole('button', { name: '← Drafts' })).toBeTruthy();
  });

  it('browser Back after ← Drafts returns to the Diagram tab', async () => {
    withDrafts();
    await open();
    await switchTo('Diagram');
    await userEvent.click(screen.getByRole('button', { name: '← Drafts' }));
    await expectAddress('#/session/1');

    await browserBack();

    await expectAddress('#/session/1/diagram');
    await waitFor(() => expect(tabPressed('Diagram')).toBe('true'));
  });

  it('browser Back and Forward between the code view and the drafts with a draft being edited ask nothing and keep the edit', async () => {
    await editFirst('keep me');
    const codeView = screen.getByRole('button', { name: 'Code view' });
    await waitFor(() => expect(codeView.hasAttribute('disabled')).toBe(false));
    await userEvent.click(codeView);
    await waitFor(() => expect(window.location.hash).not.toBe('#/session/1'));

    await browserBack();
    await expectAddress('#/session/1');
    await browserForward();
    await waitFor(() => expect(window.location.hash).not.toBe('#/session/1'));
    await browserBack();
    await expectAddress('#/session/1');
    await settle();

    expect(leaveQuestion()).toBeNull();
    expectEditKept();
  });

  async function closeWhileEditing() {
    const fetchMock = withDrafts();
    await open();
    await userEvent.click(
      within(card('First') ?? document.body).getByRole('button', { name: 'Edit' }),
    );
    const box = screen.getByRole('textbox', { name: 'Edit draft' });
    await userEvent.clear(box);
    await userEvent.type(box, 'keep me');
    await userEvent.click(screen.getByRole('button', { name: 'Close session' }));
    return fetchMock;
  }

  it('Close session with a draft being edited asks in the page; Stay sends no close and keeps the session and the edit', async () => {
    const fetchMock = await closeWhileEditing();

    expect(await screen.findByRole('dialog', { name: 'Leave this screen?' })).toBeTruthy();
    await answerLeave('Stay');
    await settle();

    expect(closeRequests(fetchMock)).toEqual([]);
    expect(leaveQuestion()).toBeNull();
    expect(screen.getByRole('heading', { name: '#7 Add feature' })).toBeTruthy();
    expectEditKept();
  });

  it('Close session with a draft being edited closes on Leave and asks nothing more on the way out', async () => {
    const fetchMock = await closeWhileEditing();

    await answerLeave('Leave');

    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(closeRequests(fetchMock)).toEqual(['/api/sessions/1/close']);
    await settle();
    expect(leaveQuestion()).toBeNull();
    expect(screen.getByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it('browser Back with a draft being edited lands where Back pointed once you answer Leave', async () => {
    await editFirst('keep me');

    await browserBack();
    await answerLeave('Leave');

    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    await settle();
    expect(leaveQuestion()).toBeNull();
    expect(screen.getByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    await browserForward();
    await expectAddress('#/session/1');
  });

  it('browser Back while a reply is posting asks in the page', async () => {
    const thread = aThread({ nodeId: 'PRRT_a' });
    withDrafts({
      'GET /api/sessions/1/review-threads': () =>
        Response.json({ threads: [thread], toAnswer: [thread], error: null }),
      'POST /api/sessions/1/threads/PRRT_a/reply': () => new Promise<Response>(() => {}),
    });
    await open();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (1)' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Your reply' }), 'Done.');
    await userEvent.click(screen.getByRole('button', { name: 'Comment' }));

    await browserBack();

    expect(await screen.findByRole('dialog', { name: 'Leave this screen?' })).toBeTruthy();
    await expectAddress('#/session/1');
    await answerLeave('Stay');
    await expectAddress('#/session/1');
  });

  it('switching to the diagram with only a follow-up reply typed asks nothing; the reply is still there on return', async () => {
    const thread = aThread({ nodeId: 'PRRT_a' });
    withDrafts({
      'GET /api/sessions/1/review-threads': () =>
        Response.json({ threads: [thread], toAnswer: [thread], error: null }),
    });
    await open();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (1)' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Your reply' }), 'Done.');

    await switchTo('Diagram');
    await expectAddress('#/session/1/diagram');
    await switchTo('Drafts');
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (1)' }));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your reply' }).value).toBe(
      'Done.',
    );
  });

  it('browser Back from the diagram to the drafts with only a follow-up reply typed asks nothing; leaving the session still asks', async () => {
    const thread = aThread({ nodeId: 'PRRT_a' });
    withDrafts({
      'GET /api/sessions/1/review-threads': () =>
        Response.json({ threads: [thread], toAnswer: [thread], error: null }),
    });
    await open();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (1)' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Your reply' }), 'Done.');
    await switchTo('Diagram');

    await browserBack();

    await expectAddress('#/session/1');
    await settle();
    expect(leaveQuestion()).toBeNull();
    await browserBack();
    expect(await screen.findByRole('dialog', { name: 'Leave this screen?' })).toBeTruthy();
    await answerLeave('Stay');
    await expectAddress('#/session/1');
  });

  it('a browser Back answered Stay keeps the screens after it: Forward still reaches them', async () => {
    withDrafts();
    await open();
    await switchTo('Diagram');
    await browserBack();
    await userEvent.click(
      within(card('First') ?? document.body).getByRole('button', { name: 'Edit' }),
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Edit draft' }), ' keep me');

    await browserBack();
    await answerLeave('Stay');
    await expectAddress('#/session/1');
    await browserForward();

    expect(window.location.hash).toBe('#/session/1/diagram');
  });

  it('after a jump onto an earlier entry with the same address, a Back from a new screen answered Stay keeps it, and Back and Forward still work', async () => {
    withDrafts();
    await open();
    await switchTo('Diagram');
    await switchTo('Drafts');
    await expectAddress('#/session/1');
    await moveHistory(() => window.history.go(-2));
    const codeView = () => screen.getByRole('button', { name: 'Code view' });
    await waitFor(() => expect(codeView().hasAttribute('disabled')).toBe(false));
    await userEvent.click(codeView());
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    await userEvent.type(await screen.findByRole('textbox'), 'Why?');
    const code = window.location.hash;

    await browserBack();
    await answerLeave('Stay');

    await expectAddress(code);
    expect(codeView().getAttribute('aria-pressed')).toBe('true');
    await browserBack();
    await answerLeave('Leave');
    await expectAddress('#/session/1');
    await browserBack();
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    await browserForward();
    await expectAddress('#/session/1');
  });

  async function secondBackDroppingTheUndo() {
    withDrafts();
    await open();
    const codeView = () => screen.getByRole('button', { name: 'Code view' });
    await waitFor(() => expect(codeView().hasAttribute('disabled')).toBe(false));
    await userEvent.click(codeView());
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    await userEvent.type(await screen.findByRole('textbox'), 'Why?');
    const code = window.location.hash;
    vi.spyOn(window.history, 'go').mockImplementationOnce(() => {});
    await browserBack();
    await screen.findByRole('dialog', { name: 'Leave this screen?' });
    await browserBack();
    expect(screen.getAllByRole('dialog', { name: 'Leave this screen?' })).toHaveLength(1);
    return { code, codeView };
  }

  it('a second browser Back while the leave question is open, dropping the undo, answered Stay, still ends on the shown screen and address, and the history works', async () => {
    const { code, codeView } = await secondBackDroppingTheUndo();

    await answerLeave('Stay');
    await settle();

    expect(leaveQuestion()).toBeNull();
    await expectAddress(code);
    expect(codeView().getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Why?');
    await browserBack();
    await answerLeave('Leave');
    await expectAddress('#/session/1');
    await browserBack();
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    await browserForward();
    await expectAddress('#/session/1');
  });

  it('a second browser Back while the leave question is open, dropping the undo, answered Leave, goes back one screen', async () => {
    await secondBackDroppingTheUndo();

    await answerLeave('Leave');

    expect(await screen.findByRole('list', { name: 'Draft queue' })).toBeTruthy();
    await expectAddress('#/session/1');
    await browserBack();
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it('a session closed in another tab says it was closed, after a second browser Back while the leave question was open ended its streams', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    let closed = false;
    withDrafts({
      'GET /api/sessions/1': () =>
        Response.json({ ...session, status: closed ? 'closed' : 'open' }),
    });
    await open();
    const codeView = () => screen.getByRole('button', { name: 'Code view' });
    await waitFor(() => expect(codeView().hasAttribute('disabled')).toBe(false));
    await userEvent.click(codeView());
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    await userEvent.type(await screen.findByRole('textbox'), 'Why?');
    await browserBack();
    await screen.findByRole('dialog', { name: 'Leave this screen?' });
    await browserBack();
    act(() => {
      for (const es of FakeEventSource.instances) es.abortByBrowser();
    });
    await answerLeave('Stay');
    await settle();
    await userEvent.clear(screen.getByRole('textbox'));

    closed = true;
    await waitFor(
      () => {
        FakeEventSource.all.emit('closed', null);
        expect(screen.getByRole('alert').textContent).toBe('Session 1 was closed.');
      },
      { timeout: 2000 },
    );
  });

  async function commentInCodeView() {
    withDrafts();
    await open();
    const codeView = screen.getByRole('button', { name: 'Code view' });
    await waitFor(() => expect(codeView.hasAttribute('disabled')).toBe(false));
    await userEvent.click(codeView);
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    await userEvent.type(await screen.findByRole('textbox'), 'Why?');
  }

  const expectCodeViewKept = () => {
    expect(screen.getByRole('button', { name: 'Code view' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Why?');
  };

  it('← Back to drafts with a comment typed asks in the page; Stay keeps the code view and the text, Leave goes to the drafts', async () => {
    await commentInCodeView();
    const code = window.location.hash;

    await userEvent.click(screen.getByRole('button', { name: '← Back to drafts' }));
    await answerLeave('Stay');

    expect(leaveQuestion()).toBeNull();
    await expectAddress(code);
    expectCodeViewKept();

    await userEvent.click(screen.getByRole('button', { name: '← Back to drafts' }));
    await answerLeave('Leave');

    expect(await screen.findByRole('list', { name: 'Draft queue' })).toBeTruthy();
  });

  async function commentWithDraftsAhead() {
    withDrafts();
    await open();
    const codeView = screen.getByRole('button', { name: 'Code view' });
    await waitFor(() => expect(codeView.hasAttribute('disabled')).toBe(false));
    await userEvent.click(codeView);
    await userEvent.click(await screen.findByRole('button', { name: '← Back to drafts' }));
    await expectAddress('#/session/1');
    await browserBack();
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    await userEvent.type(await screen.findByRole('textbox'), 'Why?');
  }

  it('browser Forward with a comment typed asks in the page, keeping the screen and the address until answered; Stay keeps them and the text', async () => {
    await commentWithDraftsAhead();
    const code = window.location.hash;

    await browserForward();

    expect(await screen.findByRole('dialog', { name: 'Leave this screen?' })).toBeTruthy();
    await expectAddress(code);
    await answerLeave('Stay');
    await expectAddress(code);
    expectCodeViewKept();
  });

  it('a browser Forward answered Stay keeps the history as it was: Back then goes to the screen before', async () => {
    await commentWithDraftsAhead();
    const length = window.history.length;

    await browserForward();
    await answerLeave('Stay');
    await settle();
    expect(window.history).toHaveLength(length);

    await browserBack();
    await answerLeave('Leave');
    expect(await screen.findByRole('list', { name: 'Draft queue' })).toBeTruthy();
    await browserBack();
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });

  it('a typed address answered Stay, reached later by a jump of two, still undoes a Back from it answered Stay', async () => {
    await commentInCodeView();
    const code = window.location.hash;
    const typed = code.replace(/line=\d+/, 'line=9');
    await moveHistory(() => {
      window.location.hash = typed;
    });
    await answerLeave('Stay');
    await expectAddress(code);
    await browserBack();
    await answerLeave('Leave');
    await expectAddress('#/session/1');
    await moveHistory(() => window.history.go(2));
    await expectAddress(typed);
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    await userEvent.type(await screen.findByRole('textbox'), 'Why?');

    await browserBack();
    await answerLeave('Stay');

    await expectAddress(typed);
    expectCodeViewKept();
  });

  async function editInCodeView(list = suggestions) {
    withDrafts({}, list);
    await open();
    await userEvent.click(
      within(card('First') ?? document.body).getByRole('button', { name: /^Go to / }),
    );
    const margin = await screen.findByRole('complementary', { name: 'Drafts beside the code' });
    await userEvent.click(await within(margin).findByRole('button', { name: 'Edit' }));
    const box = within(margin).getByRole('textbox', { name: 'Edit draft' });
    await userEvent.clear(box);
    await userEvent.type(box, 'keep me');
    act(() => box.blur());
  }

  const listEdit = () =>
    within(card('First') ?? document.body).getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Edit draft',
    }).value;

  it.each([
    ['Esc', () => userEvent.keyboard('{Escape}')],
    [
      '← Back to drafts',
      () => userEvent.click(screen.getByRole('button', { name: '← Back to drafts' })),
    ],
    ['browser Back', () => browserBack()],
  ])(
    '%s from the code view with a draft edited in its side panel asks nothing and the Drafts list shows the edit; leaving the session still asks',
    async (_, leave) => {
      await editInCodeView();

      await leave();
      await expectAddress('#/session/1');

      await waitFor(() => expect(listEdit()).toBe('keep me'));
      await userEvent.click(screen.getByRole('button', { name: '← Back' }));
      expect(await screen.findByRole('dialog', { name: 'Leave this screen?' })).toBeTruthy();
    },
  );

  it('a side-panel edit survives moving to another draft and back, and closing the code view: no question, the Drafts list shows it; leaving the session asks', async () => {
    await editInCodeView([
      ...suggestions,
      aDraft({ id: 3, line: 6, endLine: 6, body: '**Third**\n\nThree.' }),
    ]);
    const margin = screen.getByRole('complementary', { name: 'Drafts beside the code' });

    await userEvent.click(within(margin).getByRole('heading', { name: 'Third' }));
    await waitFor(() =>
      expect(within(margin).queryByRole('textbox', { name: 'Edit draft' })).toBeNull(),
    );
    await userEvent.click(within(margin).getByRole('heading', { name: 'First' }));
    expect(
      (await within(margin).findByRole<HTMLTextAreaElement>('textbox', { name: 'Edit draft' }))
        .value,
    ).toBe('keep me');
    await userEvent.keyboard('{Escape}');
    await expectAddress('#/session/1');
    await waitFor(() => expect(listEdit()).toBe('keep me'));
    await userEvent.type(
      within(card('First') ?? document.body).getByRole('textbox', { name: 'Edit draft' }),
      ' too',
    );
    expect(listEdit()).toBe('keep me too');
    await userEvent.click(screen.getByRole('button', { name: '← Back' }));
    expect(await screen.findByRole('dialog', { name: 'Leave this screen?' })).toBeTruthy();
  });

  it('Esc in the code view with a comment typed asks first; Stay keeps the code view and the text', async () => {
    await commentInCodeView();
    const code = window.location.hash;

    await userEvent.keyboard('{Escape}');
    await answerLeave('Stay');
    await act(() => new Promise((r) => setTimeout(r, 200)));
    await expectAddress(code);
    expectCodeViewKept();
  });

  it('Esc again while the code view slides out, after answering Leave, asks nothing more', async () => {
    await commentInCodeView();
    act(() => screen.getByRole('textbox').blur());

    await userEvent.keyboard('{Escape}');
    await answerLeave('Leave');
    await userEvent.keyboard('{Escape}');
    await act(() => new Promise((r) => setTimeout(r, 200)));

    expect(leaveQuestion()).toBeNull();
    expect(await screen.findByRole('list', { name: 'Draft queue' })).toBeTruthy();
  });

  it('Esc that ends a composition in the comment box asks nothing and keeps the code view and the text', async () => {
    await commentInCodeView();
    const code = window.location.hash;

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape', isComposing: true });
    await act(() => new Promise((r) => setTimeout(r, 200)));

    expect(leaveQuestion()).toBeNull();
    await expectAddress(code);
    expectCodeViewKept();
  });

  it('Esc in a changed margin draft edit asks "Throw away your edits?" in the page, not "Leave this screen?", and keeps the code view', async () => {
    withDrafts();
    await open();
    await userEvent.click(
      within(card('First') ?? document.body).getByRole('button', { name: /^Go to / }),
    );
    const margin = await screen.findByRole('complementary', { name: 'Drafts beside the code' });
    await userEvent.click(await within(margin).findByRole('button', { name: 'Edit' }));
    const box = within(margin).getByRole('textbox', { name: 'Edit draft' });
    await userEvent.type(box, ' more');
    const code = window.location.hash;

    await userEvent.keyboard('{Escape}');
    await act(() => new Promise((r) => setTimeout(r, 200)));

    expect(within(margin).getByRole('group', { name: 'Throw away your edits?' })).toBeTruthy();
    expect(leaveQuestion()).toBeNull();
    await expectAddress(code);
    expect(screen.getByRole('region', { name: /^Code of / })).toBeTruthy();
  });

  it('clicking the lit Code view button with a comment typed stays put: no question, the code view and the text kept', async () => {
    await commentInCodeView();
    const code = window.location.hash;

    await userEvent.click(screen.getByRole('button', { name: 'Code view' }));
    await settle();

    expect(leaveQuestion()).toBeNull();
    await expectAddress(code);
    expectCodeViewKept();
  });

  it('browser Back asks nothing with nothing typed, or with a comment typed and then cleared', async () => {
    withDrafts();
    await open();
    await clickDraft('First');
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    const comment = screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–4' });
    await userEvent.type(comment, 'Why?');
    await userEvent.clear(comment);

    await browserBack();

    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
    expect(leaveQuestion()).toBeNull();
  });

  it('clicking a draft shows its code under it at its lines; another moves it there; again closes it', async () => {
    withDrafts();
    await open();
    await clickDraft('First');
    const code = await waitFor(() => {
      const e = codeUnder('First');
      if (!e) throw new Error('no code under First');
      return e;
    });
    expect(code.dataset['path']).toBe('src/app.ts');
    expect(code.dataset['fit']).toBe('1–6');
    expect(card('First')?.getAttribute('aria-current')).toBe('true');

    await clickDraft('Second');
    expect((await screen.findByTestId('editor')).dataset['path']).toBe('src/b.ts');
    expect(codeUnder('Second')?.dataset['fit']).toBe('5–11');
    expect(screen.getAllByTestId('editor')).toHaveLength(1);

    await clickDraft('Second');
    expect(screen.queryByTestId('editor')).toBeNull();
    expect(card('Second')?.getAttribute('aria-current')).toBe('true');
  });

  it.each([
    { line: 12, endLine: 20, fit: '9–23', rows: '15' },
    { line: 2, endLine: 2, fit: '1–5', rows: '5' },
    { line: 5, endLine: 40, fit: '2–43', rows: '42' },
  ])(
    'the code under a draft at $line–$endLine shows its lines whole with three around them: $fit, $rows rows before the editor measures them',
    async ({ line, endLine, fit, rows }) => {
      const long = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n');
      withDrafts(
        {
          'GET /api/sessions/1/files': () =>
            Response.json([aChangedFileAt('src/app.ts', 40), aChangedFile({ path: 'src/b.ts' })]),
          [`GET /api/sessions/1/diff?path=${encodeURIComponent('src/app.ts')}`]: () =>
            Response.json({ base: 'a', head: long, binary: false }),
        },
        [aDraft({ id: 1, line, endLine, body: '**In the hunk**\n\nOne.' })],
      );
      await open();
      await clickDraft('In the hunk');
      const editor = await screen.findByTestId('editor');
      expect(editor.dataset['fit']).toBe(fit);
      expect(editor.dataset['reveal']).toBe('');
      expect(
        screen
          .getByRole('region', { name: 'Code under the draft' })
          .style.getPropertyValue('--code-rows'),
      ).toBe(rows);
    },
  );

  it('lines selected in the code under a draft can be commented on', async () => {
    const fetchMock = withDrafts({
      'POST /api/sessions/1/drafts': () => Response.json(aDraft({ id: 9, origin: 'user' })),
    });
    await open();
    await clickDraft('First');
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–4' }),
      'Why?',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));
    await waitFor(() => expect(callsTo(fetchMock, '/api/sessions/1/drafts')).not.toEqual([]));
  });

  it('a draft added in the code under a draft leaves that draft current and expanded', async () => {
    withDrafts({
      'POST /api/sessions/1/drafts': () =>
        Response.json(aDraft({ id: 9, origin: 'user', body: 'Why?' })),
    });
    await open();
    await clickDraft('First');
    await userEvent.click(await screen.findByRole('button', { name: 'Select lines 3–4' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–4' }),
      'Why?',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));

    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: /^New draft on/ })).toBeNull(),
    );
    expect(codeUnder('First')).toBeTruthy();
    expect(
      [...document.querySelectorAll('[aria-current="true"]')].map((el) => el.textContent),
    ).toEqual([card('First')?.textContent]);
  });

  it('says where a draft added in the code under a draft went, until lines are selected again', async () => {
    withDrafts({
      'POST /api/sessions/1/drafts': () =>
        Response.json(aDraft({ id: 9, origin: 'user', body: 'Why?' })),
    });
    await open();
    await clickDraft('First');
    const select = await screen.findByRole('button', { name: 'Select lines 3–4' });
    await userEvent.click(select);
    await userEvent.type(
      screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–4' }),
      'Why?',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));

    expect((await screen.findByText('Draft added on src/app.ts:3–4')).getAttribute('role')).toBe(
      'status',
    );
    await userEvent.click(select);
    expect(screen.queryByText('Draft added on src/app.ts:3–4')).toBeNull();
  });

  it('its location chip opens the full-screen code view; its one Back goes to the drafts, showing the code under it again', async () => {
    withDrafts();
    await open();
    await clickDraft('First');
    await screen.findByTestId('editor');

    await userEvent.click(screen.getByRole('button', { name: 'Go to src/app.ts:3' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Code view' }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );
    expect((await screen.findByTestId('editor')).dataset['reveal']).toBe('3');
    expect(screen.getAllByTestId('editor')).toHaveLength(1);
    expect(window.location.hash).toBe('#/session/1/code?file=src%2Fapp.ts&line=3');
    expect(screen.getAllByRole('button', { name: /Back/ }).map((b) => b.textContent)).toEqual([
      '← Back to drafts',
    ]);

    await userEvent.click(screen.getByRole('button', { name: '← Back to drafts' }));
    await screen.findByRole('list', { name: 'Draft queue' });
    expect(window.location.hash).toBe('#/session/1');
    await waitFor(() => expect(codeUnder('First')).toBeTruthy());
    expect(screen.getAllByTestId('editor')).toHaveLength(1);
  });

  it('Open full file opens the full-screen code view at the draft, with the draft margin and its URL', async () => {
    withDrafts();
    await open();
    await clickDraft('Second');
    await screen.findByTestId('editor');

    await userEvent.click(screen.getByRole('button', { name: 'Open full file' }));
    await waitFor(() =>
      expect(window.location.hash).toBe('#/session/1/code?file=src%2Fb.ts&line=8'),
    );
    expect(screen.getAllByTestId('editor')).toHaveLength(1);
    expect((await screen.findByTestId('editor')).dataset['reveal']).toBe('8');
    expect(screen.getByRole('complementary', { name: 'Drafts beside the code' })).toBeTruthy();
  });

  it('a draft whose lines are no longer in its file says so, and one whose file is gone says so', async () => {
    withDrafts(
      {
        [`GET /api/sessions/1/file?path=${encodeURIComponent('src/gone.ts')}`]: () =>
          Response.json({ error: 'No such file at the PR head' }, { status: 404 }),
      },
      [
        aDraft({ id: 1, line: 30, endLine: 31, body: '**Past the end**\n\nOne.' }),
        aDraft({ id: 2, file: 'src/gone.ts', line: 2, endLine: 2, body: '**Gone**\n\nTwo.' }),
        aDraft({ id: 3, line: 2, endLine: 2, stale: true, body: '**Moved**\n\nThree.' }),
      ],
    );
    await open();
    await clickDraft('Past the end');
    expect(
      await within(card('Past the end') ?? document.body).findByText(
        'src/app.ts:30–31 is no longer in the file.',
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId('editor')).toBeNull();

    await clickDraft('Gone');
    expect(
      await within(card('Gone') ?? document.body).findByText('src/gone.ts no longer exists.'),
    ).toBeTruthy();

    await clickDraft('Moved');
    expect(
      await within(card('Moved') ?? document.body).findByText(
        'src/app.ts:2 is no longer in the file.',
      ),
    ).toBeTruthy();
  });

  it('a draft that starts in its file but runs past the end still shows its code', async () => {
    withDrafts({}, [aDraft({ id: 1, line: 8, endLine: 14, body: '**Runs over**\n\nOne.' })]);
    await open();
    await clickDraft('Runs over');
    expect(await screen.findByTestId('editor')).toBeTruthy();
    expect(screen.queryByText(/is no longer in the file/)).toBeNull();
  });

  const openFromRail = async (file: ChangedFile) => {
    withDrafts({ 'GET /api/sessions/1/files': () => Response.json([aChangedFile(), file]) });
    await open();
    const list = screen.getByRole('list', { name: 'Changed files' });
    await userEvent.click(within(list).getByRole('button', { name: /src\/b\.ts/ }));
    return screen.findByTestId('editor');
  };

  it('a changed file in the rail opens the full-screen code view at its first change', async () => {
    const editor = await openFromRail(aChangedFileAt('src/b.ts', 118));

    expect(editor.dataset['path']).toBe('src/b.ts');
    expect(editor.dataset['reveal']).toBe('118');
    expect(screen.getByRole('button', { name: 'Code view' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(window.location.hash).toBe('#/session/1/code?file=src%2Fb.ts&line=118');
  });

  it.each<[string, Partial<ChangedFile>]>([
    [
      'a file changed from line 1',
      { hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4 }] },
    ],
    [
      'an added file',
      { status: 'added', hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 20 }] },
    ],
    [
      'a deleted file',
      { status: 'deleted', hunks: [{ oldStart: 1, oldLines: 20, newStart: 0, newLines: 0 }] },
    ],
  ])('%s opens from the rail at line 1', async (_, over) => {
    const editor = await openFromRail(aChangedFile({ path: 'src/b.ts', ...over }));

    expect(editor.dataset['reveal']).toBe('1');
    expect(window.location.hash).toBe('#/session/1/code?file=src%2Fb.ts&line=1');
  });

  it('a rename without changes says so and opens from the rail at line 1', async () => {
    const editor = await openFromRail(
      aChangedFile({
        path: 'src/b.ts',
        oldPath: 'src/old.ts',
        status: 'renamed',
        additions: 0,
        deletions: 0,
      }),
    );

    expect(screen.getByText('Renamed from src/old.ts without changes.')).toBeTruthy();
    expect(editor.dataset['reveal']).toBe('1');
    expect(window.location.hash).toBe('#/session/1/code?file=src%2Fb.ts&line=1');
  });

  it('j / k move through the list and a accepts the current draft', async () => {
    const fetchMock = withDrafts();
    await open();
    await userEvent.click(
      within(card('First') ?? document.body).getByRole('heading', { name: 'First' }),
    );
    await userEvent.keyboard('j');
    expect(card('Second')?.getAttribute('aria-current')).toBe('true');
    await userEvent.keyboard('k');
    expect(card('First')?.getAttribute('aria-current')).toBe('true');

    await userEvent.keyboard('a');
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/sessions/1/drafts/1', 'PATCH')).not.toEqual([]),
    );
  });

  it('j / k and a / d move the expanded draft along', async () => {
    withDrafts();
    await open();
    await clickDraft('First');
    await waitFor(() => expect(codeUnder('First')).toBeTruthy());

    await userEvent.keyboard('j');
    await waitFor(() => expect(codeUnder('Second')?.dataset['path']).toBe('src/b.ts'));
    expect(codeUnder('First')).toBeNull();
    await userEvent.keyboard('k');
    await waitFor(() => expect(codeUnder('First')).toBeTruthy());

    await userEvent.keyboard('a');
    await waitFor(() => expect(codeUnder('Second')).toBeTruthy());
    expect(card('Second')?.getAttribute('aria-current')).toBe('true');
    expect(screen.getAllByTestId('editor')).toHaveLength(1);
  });
});

describe("a draft's diagram (#81)", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {};
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  const badge =
    'packs/logistics_ui/app/components/logistics_ui/freight_delivery_notes/parcel_status_badge.rb';
  const suggestions = [
    aDraft({ id: 1, file: badge, line: 3, endLine: 3, body: '**Badge**\n\nOne.' }),
    aDraft({ id: 2, file: 'lib/nowhere.rb', line: 8, endLine: 8, body: '**Nowhere**\n\nTwo.' }),
  ];
  const stored =
    (graph = fdnLayered) =>
    () =>
      Response.json({
        runId: 4,
        createdAt: '2026-11-28T12:01:00.000Z',
        layout: { positions: {}, layers: {}, groups: {} },
        graph,
      });
  const nowhere = {
    ...fdnLayered,
    nodes: [
      ...fdnLayered.nodes,
      {
        id: 'nowhere',
        label: 'Nowhere helper',
        kind: 'service' as const,
        layer: fdnLayered.nodes[0]?.layer ?? '',
        files: ['lib/nowhere.rb'],
        changed: true,
      },
    ],
    edges: [...fdnLayered.edges, { from: 'nowhere', to: 'fdn-model' }],
  };
  const START_MAP_URL = '/api/sessions/1/agents/cartographer/run';
  const mapStarted = () => Response.json({}, { status: 202 });
  function withDrafts({ startMap = mapStarted } = {}) {
    return stubApi({
      sessions: [session],
      more: {
        'GET /api/sessions/1/files': () => Response.json([aChangedFile({ path: badge })]),
        'GET /api/sessions/1/drafts': () => Response.json(suggestions),
        'GET /api/sessions/1/diagram': stored(),
        'POST /api/sessions/1/diagram/expand': stored(nowhere),
        [`POST ${START_MAP_URL}`]: startMap,
      },
    });
  }
  const open = async () => {
    render(<App />);
    await resume(/^PR #7 Add feature/);
    await screen.findByRole('list', { name: 'Draft queue' });
  };
  const card = (title: string) => {
    const li = within(screen.getByRole('list', { name: 'Draft queue' }))
      .getByRole('heading', { name: title })
      .closest('li');
    if (!li) throw new Error(`no card ${title}`);
    return li;
  };
  const diagramOf = (title: string) =>
    userEvent.click(within(card(title)).getByRole('button', { name: 'Diagram' }));
  const cartographer = (status: 'done' | 'working', step: AgentRun['step'] = null) =>
    FakeEventSource.all.emit('runs', [aRun({ id: 4, agentKey: 'cartographer', status, step })]);
  const maps = () => screen.queryAllByRole('region', { name: /^Map around / });

  it("shows the boxes on the draft's file and their neighbours under the draft, with no agent run", async () => {
    const fetchMock = withDrafts();
    await open();
    cartographer('done');
    await diagramOf('Badge');

    const map = await within(card('Badge')).findByRole('region', { name: `Map around ${badge}` });
    expect(await within(map).findByText('ParcelStatusBadge', {}, { timeout: 5000 })).toBeTruthy();
    for (const neighbour of ['FDN Parcels Table', 'Carrier Parcel & Submissions', 'Locales (i18n)'])
      expect(within(map).getByText(neighbour)).toBeTruthy();
    expect(within(map).queryByText('FDN Controller (logistics)')).toBeNull();
    expect(screen.getByRole('list', { name: 'Draft queue' })).toBeTruthy();
    expect(callsTo(fetchMock, /\/diagram/)).toEqual([]);
  });

  it('says when the draft’s file is not on the map, and Add it to the map pulls its box in', async () => {
    const fetchMock = withDrafts();
    await open();
    cartographer('done');
    await diagramOf('Nowhere');

    const map = within(card('Nowhere'));
    expect((await map.findByText(/isn’t on the map yet/)).textContent).toBe(
      'nowhere.rb isn’t on the map yet.',
    );
    await userEvent.click(map.getByRole('button', { name: 'Add it to the map' }));
    expect(await map.findByText('Nowhere helper', {}, { timeout: 5000 })).toBeTruthy();
    expect(map.getByText('FreightDeliveryNote')).toBeTruthy();
    const [expand] = callsTo(fetchMock, '/api/sessions/1/diagram/expand');
    expect(sentJson(expand)).toEqual({ file: 'lib/nowhere.rb' });
  });

  it('shows a box pulled in under a draft on the full map too', async () => {
    withDrafts();
    await open();
    cartographer('done');
    await diagramOf('Nowhere');
    const map = within(card('Nowhere'));
    await userEvent.click(await map.findByRole('button', { name: 'Add it to the map' }));
    await map.findByText('Nowhere helper', {}, { timeout: 5000 });

    await userEvent.click(
      within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: 'Diagram' }),
    );
    const full = await screen.findByRole('region', { name: 'System diagram' });
    expect(await within(full).findByText('Nowhere helper', {}, { timeout: 5000 })).toBeTruthy();
  });

  const openBox = async (label: string) => {
    const fetchMock = withDrafts();
    await open();
    cartographer('done');
    await diagramOf('Badge');
    const map = within(card('Badge'));
    fireEvent.click(await map.findByRole('button', { name: `Open ${label}` }, { timeout: 5000 }));
    const pane = await screen.findByRole('region', { name: `Code of ${label}` });
    return { pane, fetchMock };
  };
  const inFullScreen = () =>
    expect(screen.getByRole('button', { name: 'Code view' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  const fetched = (fetchMock: ReturnType<typeof withDrafts>, what: 'diff' | 'file', path: string) =>
    callsTo(fetchMock, `/api/sessions/1/${what}?path=${encodeURIComponent(path)}`, 'GET');

  it("a changed box in a draft's diagram opens its changed files as diffs, full-screen", async () => {
    const { fetchMock } = await openBox('ParcelStatusBadge');

    await waitFor(() => expect(fetched(fetchMock, 'diff', badge)).toHaveLength(1));
    expect(fetched(fetchMock, 'file', badge)).toEqual([]);
    inFullScreen();
    expect(screen.queryByRole('list', { name: 'Draft queue' })).toBeNull();
  });

  it("an unchanged box in a draft's diagram opens its files read-only, full-screen", async () => {
    const { pane, fetchMock } = await openBox('Carrier Parcel & Submissions');

    expect(
      within(pane)
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual(['carrier_parcel.rb', 'carrier_parcel_submission.rb']);
    await waitFor(() =>
      expect(fetched(fetchMock, 'file', 'app/models/carrier_parcel.rb')).toHaveLength(1),
    );
    inFullScreen();
  });

  it("a box with no files in a draft's diagram says so", async () => {
    const { pane } = await openBox('WUI Component Library');

    expect(within(pane).getByText('No files')).toBeTruthy();
  });

  it("Back from a box opened in a draft's diagram returns to the draft and its diagram", async () => {
    await openBox('ParcelStatusBadge');

    await userEvent.click(screen.getByRole('button', { name: '← Back to drafts' }));
    await screen.findByRole('list', { name: 'Draft queue' });
    expect(screen.queryByRole('region', { name: /^Code of / })).toBeNull();
    expect(
      await within(card('Badge')).findByRole('region', { name: `Map around ${badge}` }),
    ).toBeTruthy();
  });

  it('says the map could not be loaded, with no empty brackets when there is no reason', async () => {
    stubApi({
      sessions: [session],
      more: {
        'GET /api/sessions/1/files': () => Response.json([aChangedFile({ path: badge })]),
        'GET /api/sessions/1/drafts': () => Response.json(suggestions),
        'GET /api/sessions/1/diagram': () => Response.json({ error: '' }, { status: 500 }),
      },
    });
    await open();
    cartographer('done');
    await diagramOf('Badge');
    const alert = await within(card('Badge')).findByRole('alert');
    expect(alert.textContent).toMatch(/Could not load the map\.$/);
  });

  it('says the map is being built while the Cartographer runs with no map yet', async () => {
    withDrafts();
    await open();
    cartographer('working');
    await diagramOf('Badge');
    expect(within(card('Badge')).getByRole('status').textContent).toMatch(/map is being built/);
  });

  it('says a file on no box is still being placed while the agent works, and offers it afterwards', async () => {
    withDrafts();
    await open();
    cartographer('working', 'slice');
    await diagramOf('Nowhere');
    const map = within(card('Nowhere'));
    expect((await map.findByText(/still being placed/)).textContent).toMatch('nowhere.rb');
    expect(map.queryByRole('button', { name: 'Add it to the map' })).toBeNull();

    cartographer('working', 'base-map-update');

    expect(await map.findByRole('button', { name: 'Add it to the map' })).toBeTruthy();
  });

  const noCartographer = () => FakeEventSource.all.emit('runs', [aRun({ status: 'done' })]);

  it('says why the map could not start, and starts it again on Try again', async () => {
    const startMap = vi
      .fn(mapStarted)
      .mockReturnValueOnce(Response.json({ error: 'claude is not installed' }, { status: 500 }));
    withDrafts({ startMap });
    await open();
    noCartographer();
    await diagramOf('Badge');
    const badgeCard = within(card('Badge'));
    expect((await badgeCard.findByRole('alert')).textContent).toMatch('claude is not installed');

    await userEvent.click(badgeCard.getByRole('button', { name: 'Try again' }));

    expect((await badgeCard.findByRole('status')).textContent).toMatch(/map is being built/);
    expect(badgeCard.queryByRole('alert')).toBeNull();
    expect(startMap).toHaveBeenCalledTimes(2);
  });

  it("does not start the map again when a second draft's diagram is opened", async () => {
    const fetchMock = withDrafts();
    await open();
    noCartographer();
    await diagramOf('Badge');
    await diagramOf('Nowhere');

    const status = await within(card('Nowhere')).findByRole('status');
    expect(status.textContent).toMatch(/map is being built/);
    expect(callsTo(fetchMock, START_MAP_URL)).toHaveLength(1);
  });

  it('shows one draft expanded at a time, and Code takes the diagram away', async () => {
    withDrafts();
    await open();
    cartographer('done');
    await diagramOf('Badge');
    expect(await within(card('Badge')).findByRole('region', { name: /^Map around/ })).toBeTruthy();

    await diagramOf('Nowhere');
    expect(maps()).toHaveLength(1);
    expect(within(card('Nowhere')).getByRole('region', { name: /^Map around/ })).toBeTruthy();
    expect(
      within(card('Badge')).getByRole('button', { name: 'Diagram' }).getAttribute('aria-pressed'),
    ).toBe('false');

    await userEvent.click(within(card('Nowhere')).getByRole('button', { name: 'Code' }));
    expect(maps()).toHaveLength(0);
    await diagramOf('Nowhere');
    expect(maps()).toHaveLength(1);
  });
});
