import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { PrPage, PrSummary, RepoPrs, Session } from '../api';
import { App } from '../App';
import { aPr, aRepoPrs, aSession } from '../testing/builders';
import { callsTo } from '../testing/fetchCalls';

const REPO = '/dev/other';
const repoQuery = `repo=${encodeURIComponent(REPO)}`;

const page = (prs: PrSummary[], total = prs.length): PrPage => ({ prs, total });

const LISTS: RepoPrs = {
  feedbackWaiting: [aPr({ number: 1, title: 'Waiting on me', author: 'me' })],
  mine: page([
    aPr({ number: 1, title: 'Waiting on me', author: 'me' }),
    aPr({ number: 2, title: 'Quiet', author: 'me' }),
  ]),
  requested: page([aPr({ number: 7 })], 240),
};

function stubApi({
  lists = () => Response.json(LISTS),
  search = () => Response.json(page([aPr({ number: 8, title: 'Fix bug', author: 'hubot' })])),
  sessions = [
    aSession({ id: 3, repo: REPO, prNumber: 2 }),
    aSession({ id: 4, repo: '/dev/elsewhere', prNumber: 1 }),
  ],
  defaultBase = 'origin/main',
  started = aSession({ id: 9, kind: 'local', repo: REPO }),
}: {
  lists?: () => Response;
  search?: (q: string) => Response;
  sessions?: Session[];
  defaultBase?: string | null;
  started?: Session;
} = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? 'GET'} ${url}`;
    if (route === 'GET /api/repos')
      return Response.json([{ path: REPO, name: 'other', lastOpened: null }]);
    if (route === 'POST /api/repos/open') return Response.json({ ok: true });
    if (route === 'GET /api/sessions') return Response.json(sessions);
    if (route === `GET /api/repo-prs?${repoQuery}`) return lists();
    if (url.startsWith(`/api/prs?${repoQuery}&q=`))
      return search(new URLSearchParams(url.split('?', 2)[1]).get('q') ?? '');
    if (route === 'POST /api/local-sessions') return Response.json(started);
    if (route === `GET /api/local-bases?${repoQuery}`) {
      return Response.json({ defaultBase, branch: 'mywork', branches: ['main'] });
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

// The JSON bodies POSTed to `url`.
const posted = (f: ReturnType<typeof stubApi>, url: string) =>
  f.mock.calls
    .filter(([u, init]) => u === url && init?.method === 'POST')
    .map(([, init]): unknown => JSON.parse(typeof init?.body === 'string' ? init.body : 'null'));
const searched = (f: ReturnType<typeof stubApi>) => callsTo(f, /^\/api\/prs\?/, 'GET').length > 0;

async function openRepo(api: Parameters<typeof stubApi>[0] = {}) {
  const fetchMock = stubApi(api);
  render(<App />);
  const repos = await screen.findByRole('list', { name: 'Repos' });
  await userEvent.click(within(repos).getByRole('button', { name: /other/ }));
  return fetchMock;
}

const list = (name: string) => screen.findByRole('list', { name });
const titles = (ul: HTMLElement) =>
  within(ul)
    .getAllByRole('button')
    .map((b) => b.querySelector('strong')?.textContent);
const searchBox = () => screen.getByRole('searchbox', { name: 'Search open PRs' });
async function searchFor(text: string) {
  await userEvent.clear(searchBox());
  if (text !== '') await userEvent.type(searchBox(), text);
  await userEvent.click(screen.getByRole('button', { name: 'Search' }));
}

describe('repo page header', () => {
  it('shows the brand and a way back to all repos', async () => {
    await openRepo();
    await screen.findByRole('heading', { name: 'other' });

    expect(document.querySelector('.brand [data-fox="face"]')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '← All repos' }));
    expect(await screen.findByRole('heading', { name: 'Pick a repo' })).toBeTruthy();
  });
});

describe('repo page lists', () => {
  it('shows my PRs with feedback waiting, my review requests and all my open PRs', async () => {
    await openRepo();

    expect(titles(await list('Feedback waiting'))).toEqual(['#1 Waiting on me']);
    expect(titles(await list('Review requested'))).toEqual(['#7 Add feature']);
    expect(titles(await list('My open PRs'))).toEqual(['#1 Waiting on me', '#2 Quiet']);
  });

  it('says when a list is capped, and that the search finds the rest', async () => {
    await openRepo();
    await list('Review requested');

    expect(screen.getByText('Showing 1 of 240. Search to find the others.')).toBeTruthy();
    expect(screen.queryByText(/Showing 2 of/)).toBeNull();
  });

  it('marks the PRs that have an open session in this repo', async () => {
    await openRepo();

    const [waiting, quiet] = within(await list('My open PRs')).getAllByRole('button');
    expect(quiet && within(quiet).queryByText('Open session')).toBeTruthy();
    expect(waiting && within(waiting).queryByText('Open session')).toBeNull();
  });

  it('says plainly when a list is empty', async () => {
    await openRepo({ lists: () => Response.json(aRepoPrs()) });

    expect(await screen.findByText('No PRs with feedback waiting.')).toBeTruthy();
    expect(screen.getByText('No review requests.')).toBeTruthy();
    expect(screen.getByText('You have no open PRs.')).toBeTruthy();
  });

  it('shows an error with Retry when the lists fail to load', async () => {
    let fail = true;
    await openRepo({
      lists: () =>
        fail
          ? Response.json({ error: 'gh: not logged in' }, { status: 500 })
          : Response.json(LISTS),
    });

    expect(await screen.findByText(/gh: not logged in/)).toBeTruthy();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await list('My open PRs')).toBeTruthy();
  });

  it('asks before starting a review of a listed PR, saying which PR and how big it is', async () => {
    const fetchMock = await openRepo();

    await userEvent.click(within(await list('Review requested')).getByRole('button'));
    const ask = screen.getByRole('dialog', { name: 'Start review' });
    expect(ask.textContent).toContain('#7 Add feature');
    expect(ask.textContent).toContain('octocat');
    expect(ask.textContent).toContain('+1 −2 · 3 files');
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(posted(fetchMock, '/api/sessions')).toEqual([]);

    await userEvent.click(within(ask).getByRole('button', { name: 'Start review' }));
    await waitFor(() =>
      expect(posted(fetchMock, '/api/sessions')).toEqual([{ repo: REPO, pr: 7 }]),
    );
    expect(screen.queryByRole('dialog', { name: 'Start review' })).toBeNull();
  });

  it.each([
    ['Cancel', () => userEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
    ['Escape', () => userEvent.keyboard('{Escape}')],
  ])('%s leaves the PR unreviewed', async (_, cancel) => {
    const fetchMock = await openRepo();
    await userEvent.click(within(await list('Review requested')).getByRole('button'));

    await cancel();

    expect(screen.queryByRole('dialog', { name: 'Start review' })).toBeNull();
    expect(posted(fetchMock, '/api/sessions')).toEqual([]);
  });

  it('opens a PR that already has an open session without asking', async () => {
    const fetchMock = await openRepo();

    await userEvent.click(within(await list('My open PRs')).getByRole('button', { name: /Quiet/ }));
    await waitFor(() =>
      expect(posted(fetchMock, '/api/sessions')).toEqual([{ repo: REPO, pr: 2 }]),
    );
    expect(screen.queryByRole('dialog', { name: 'Start review' })).toBeNull();
  });

  it('has no filter chips, no separate PR URL box and no tabs', async () => {
    await openRepo();
    await list('My open PRs');

    expect(screen.queryByRole('group', { name: 'Filter PRs' })).toBeNull();
    expect(screen.queryByLabelText('PR URL or number')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  describe('in a repo with no GitHub remote', () => {
    const NO_REMOTE =
      'This repo has no GitHub remote, so it has no PRs. Add one with `git remote add origin <GitHub URL>` to review its PRs; you can still review your local changes.';
    const noRemote = () => Response.json({ noGitHubRemote: NO_REMOTE });
    const CANT_OPEN = "That PR can't be opened here: this repo has no GitHub remote.";
    const paste = async () => {
      await searchFor('https://github.com/a/b/pull/3');
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Search' })).toHaveProperty('disabled', false),
      );
    };
    const expectCalmNote = () => {
      expect(screen.getAllByText(NO_REMOTE)).toHaveLength(1);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(/Could not/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    };

    it('shows the note calmly in place of the lists, and Review my changes still works', async () => {
      await openRepo({ lists: noRemote });

      expect(await screen.findByText(NO_REMOTE)).toBeTruthy();
      expectCalmNote();
      await userEvent.click(screen.getByRole('button', { name: 'Review my changes' }));
      expect(
        await screen.findByRole('button', { name: 'Start reviewing my changes' }),
      ).toBeTruthy();
    });

    it('shows the same note for a text search', async () => {
      await openRepo({ lists: noRemote, search: noRemote });
      await screen.findByText(NO_REMOTE);

      await searchFor('fix');
      await waitFor(() => expect(window.location.hash).toContain('q=fix'));
      expect(await screen.findByText(NO_REMOTE)).toBeTruthy();
      expectCalmNote();
    });

    it('shows the note once for a pasted PR URL, drops the earlier search, and starts nothing', async () => {
      const fetchMock = await openRepo({ lists: noRemote, search: noRemote });
      await screen.findByText(NO_REMOTE);
      await searchFor('fix');
      await waitFor(() => expect(window.location.hash).toContain('q=fix'));

      await searchFor('https://github.com/a/b/pull/3');
      await waitFor(() => expect(window.location.hash).not.toContain('q='));
      await waitFor(() =>
        expect(callsTo(fetchMock, /^\/api\/prs\?.*github\.com/, 'GET')).toHaveLength(1),
      );
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Search' })).toHaveProperty('disabled', false),
      );
      expect(screen.getAllByText(CANT_OPEN)).toHaveLength(1);
      expectCalmNote();
      expect(screen.queryByRole('dialog', { name: 'Start review' })).toBeNull();
      expect(posted(fetchMock, '/api/sessions')).toEqual([]);
    });

    it('says a pasted PR URL cannot be opened here, under the lists already showing', async () => {
      await openRepo({ lists: noRemote, search: noRemote });
      await screen.findByText(NO_REMOTE);

      await paste();
      expect(await screen.findByText(CANT_OPEN)).toBeTruthy();
      expect(screen.getAllByText(CANT_OPEN)).toHaveLength(1);
      expectCalmNote();
    });

    it('drops that line on the next text search', async () => {
      await openRepo({ lists: noRemote, search: noRemote });
      await screen.findByText(NO_REMOTE);
      await paste();
      await screen.findByText(CANT_OPEN);

      await searchFor('fix');
      await waitFor(() => expect(window.location.hash).toContain('q=fix'));
      await screen.findByText(NO_REMOTE);
      expect(screen.queryByText(CANT_OPEN)).toBeNull();
    });

    it('drops that line on Clear search', async () => {
      await openRepo({ lists: noRemote, search: noRemote });
      await screen.findByText(NO_REMOTE);
      await searchFor('fix');
      await waitFor(() => expect(window.location.hash).toContain('q=fix'));
      await paste();
      await screen.findByText(CANT_OPEN);
      window.history.back();
      await waitFor(() => expect(window.location.hash).toContain('q=fix'));

      await userEvent.click(await screen.findByRole('button', { name: 'Clear search' }));
      await waitFor(() => expect(window.location.hash).not.toContain('q='));
      expect(screen.queryByText(CANT_OPEN)).toBeNull();
    });

    it('says a pasted PR URL cannot be opened here when the lists failed to load', async () => {
      await openRepo({
        lists: () => Response.json({ error: 'gh: not logged in' }, { status: 500 }),
        search: noRemote,
      });
      await screen.findByText(/gh: not logged in/);

      await paste();
      expect(await screen.findByText(CANT_OPEN)).toBeTruthy();
      expect(screen.getByText(/gh: not logged in/)).toBeTruthy();
    });
  });
});

describe('repo page search', () => {
  it('searches every open PR and opens one it found', async () => {
    const queries: string[] = [];
    const fetchMock = await openRepo({
      search: (q) => {
        queries.push(q);
        return Response.json(page([aPr({ number: 8, title: 'Fix bug', author: 'hubot' })]));
      },
    });

    await searchFor('hubot');
    const results = await list('Search results');
    expect(titles(results)).toEqual(['#8 Fix bug']);
    expect(queries).toEqual(['hubot']);
    expect(screen.queryByRole('list', { name: 'My open PRs' })).toBeNull();

    await userEvent.click(within(results).getByRole('button'));
    expect(posted(fetchMock, '/api/sessions')).toEqual([]);
    const ask = screen.getByRole('dialog', { name: 'Start review' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Start review' }));
    await waitFor(() =>
      expect(posted(fetchMock, '/api/sessions')).toEqual([{ repo: REPO, pr: 8 }]),
    );
  });

  it('goes back to the lists when the search is cleared', async () => {
    await openRepo();
    await searchFor('hubot');
    await list('Search results');

    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(await list('My open PRs')).toBeTruthy();
    expect(searchBox()).toHaveProperty('value', '');
  });

  it('keeps the search in the URL, so a reload shows it again', async () => {
    const queries: string[] = [];
    await openRepo({
      search: (q) => {
        queries.push(q);
        return Response.json(page([aPr({ number: 8, title: 'Fix bug', author: 'hubot' })]));
      },
    });
    await searchFor('fix it');
    await list('Search results');
    expect(window.location.hash).toBe(`#/repo/${encodeURIComponent(REPO)}?q=fix+it`);

    cleanup();
    render(<App />);
    expect(titles(await list('Search results'))).toEqual(['#8 Fix bug']);
    expect(searchBox()).toHaveProperty('value', 'fix it');
    expect(queries).toEqual(['fix it', 'fix it']);
  });

  it('shows the search again on browser Back, and the lists before it', async () => {
    await openRepo();
    await list('My open PRs');
    await searchFor('hubot');
    await list('Search results');
    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    await list('My open PRs');

    window.history.back();
    expect(await list('Search results')).toBeTruthy();
    expect(searchBox()).toHaveProperty('value', 'hubot');

    window.history.back();
    expect(await list('My open PRs')).toBeTruthy();
    expect(searchBox()).toHaveProperty('value', '');
  });

  it('says when a search result is capped, and to narrow the search', async () => {
    await openRepo({ search: () => Response.json(page([aPr()], 300)) });
    await searchFor('fix');
    await list('Search results');
    expect(
      screen.getByText('Showing 1 of 300. Narrow the search to find the others.'),
    ).toBeTruthy();
  });

  it('asks before starting a review of a pasted PR URL, after looking the PR up', async () => {
    const url = 'https://github.com/acme/other/pull/42';
    const queries: string[] = [];
    const fetchMock = await openRepo({
      search: (q) => {
        queries.push(q);
        return Response.json(page([aPr({ number: 42, title: 'Pasted', author: 'hubot' })]));
      },
    });

    await searchFor(url);
    const ask = await screen.findByRole('dialog', { name: 'Start review' });
    expect(queries).toEqual([url]);
    expect(ask.textContent).toContain('#42 Pasted');
    expect(ask.textContent).toContain('hubot · +1 −2 · 3 files');
    expect(posted(fetchMock, '/api/sessions')).toEqual([]);
    expect(await list('My open PRs')).toBeTruthy();
    expect(screen.queryByText(/can't be opened here/)).toBeNull();

    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Start review' })).toBeNull();
    expect(posted(fetchMock, '/api/sessions')).toEqual([]);
  });

  it('opens a pasted PR URL with an open session without asking', async () => {
    const fetchMock = await openRepo({
      search: () => Response.json(page([aPr({ number: 2, title: 'Quiet' })])),
    });

    await searchFor('https://github.com/acme/other/pull/2');
    await waitFor(() =>
      expect(posted(fetchMock, '/api/sessions')).toEqual([{ repo: REPO, pr: 2 }]),
    );
    expect(screen.queryByRole('dialog', { name: 'Start review' })).toBeNull();
  });

  it.each([
    [
      'the lookup fails',
      () => Response.json({ error: 'PR URL is for evil/x, not acme/other' }, { status: 400 }),
      'Could not open that PR: PR URL is for evil/x, not acme/other',
    ],
    [
      'there is no open PR there',
      () => Response.json(page([])),
      'Could not open that PR: No open PR at that URL.',
    ],
  ])(
    'says so plainly when %s, drops the earlier search for the lists, keeps the URL and starts nothing',
    async (_, lookUp, message) => {
      const url = 'https://github.com/evil/x/pull/42';
      const fetchMock = await openRepo({
        search: (q) =>
          q === url
            ? lookUp()
            : Response.json(page([aPr({ number: 8, title: 'Fix bug', author: 'hubot' })])),
      });
      await searchFor('fix');
      await list('Search results');

      await searchFor(url);
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(message);
      expect(alert.closest('.error-state')).toBeNull();
      expect(alert.querySelector('pre')).toBeNull();
      expect(await list('My open PRs')).toBeTruthy();
      expect(screen.queryByRole('list', { name: 'Search results' })).toBeNull();
      expect(searchBox()).toHaveProperty('value', url);
      expect(screen.queryByRole('dialog', { name: 'Start review' })).toBeNull();
      expect(posted(fetchMock, '/api/sessions')).toEqual([]);
    },
  );

  it('says plainly what to type for an empty search, without searching', async () => {
    const fetchMock = await openRepo();
    await list('My open PRs');

    await searchFor(' '.repeat(3));
    expect(screen.getByText('Type an author, title or PR number, or paste a PR URL.')).toBeTruthy();
    expect(searched(fetchMock)).toBe(false);
  });

  it('an empty search after a search with no match drops its results for the lists', async () => {
    await openRepo({ search: () => Response.json(page([])) });
    await searchFor('nonsense-xyz');
    await screen.findByText('No open PR matches “nonsense-xyz”.');

    await searchFor('');
    expect(screen.getByText('Type an author, title or PR number, or paste a PR URL.')).toBeTruthy();
    expect(screen.queryByText('No open PR matches “nonsense-xyz”.')).toBeNull();
    expect(await list('My open PRs')).toBeTruthy();
  });

  it('says plainly when no open PR has that number, or matches the text', async () => {
    await openRepo({ search: () => Response.json(page([])) });

    await searchFor('#99');
    expect(await screen.findByText('No open PR #99 in this repo.')).toBeTruthy();
    await searchFor('nothing like it');
    expect(await screen.findByText('No open PR matches “nothing like it”.')).toBeTruthy();
    expect(document.querySelector('[data-fox="tilt"]')).not.toBeNull();
  });

  it('shows a failed search as an error with Retry', async () => {
    await openRepo({
      search: () => Response.json({ error: 'gh: rate limited' }, { status: 500 }),
    });
    await searchFor('fix');
    expect(await screen.findByText(/gh: rate limited/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

describe('Review my changes', () => {
  it('starts a local review', async () => {
    const fetchMock = await openRepo();

    await userEvent.click(screen.getByRole('button', { name: 'Review my changes' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Start reviewing my changes' }),
    );
    await waitFor(() =>
      expect(posted(fetchMock, '/api/local-sessions')).toEqual([
        { repo: REPO, base: 'origin/main' },
      ]),
    );
  });

  const baseHint = async (defaultBase: string | null) => {
    await openRepo({ defaultBase });
    await userEvent.click(screen.getByRole('button', { name: 'Review my changes' }));
    return (await screen.findByText(/Diffs against the merge-base/)).textContent;
  };

  it.each([
    ['origin/main', "(default: origin/main, origin's default branch)", "this repo's main branch"],
    ['master', "(default: master, this repo's main branch)", 'origin'],
    [null, 'no default branch found, so pick one', '(default:'],
  ])('a %s default branch gives the hint %s', async (defaultBase, expected, absent) => {
    const hint = await baseHint(defaultBase);
    expect(hint).toContain(expected);
    expect(hint).not.toContain(absent);
  });

  const openReview = aSession({
    id: 5,
    kind: 'local',
    repo: REPO,
    baseRef: 'origin/main',
  });
  const REUSE_LINE = /You already have a review of your changes/;
  const openForm = async (sessions: Session[]) => {
    const fetchMock = await openRepo({ sessions, started: openReview });
    await userEvent.click(screen.getByRole('button', { name: 'Review my changes' }));
    await screen.findByRole('combobox');
    return fetchMock;
  };
  const typeBase = async (text: string) => {
    await userEvent.clear(screen.getByRole('combobox'));
    await userEvent.type(screen.getByRole('combobox'), text);
  };

  it('says it will reopen the review already open against the base, and opens it', async () => {
    const fetchMock = await openForm([openReview]);

    expect(screen.queryByRole('button', { name: 'Start reviewing my changes' })).toBeNull();
    expect(screen.getByText(REUSE_LINE).textContent).toBe(
      'You already have a review of your changes against origin/main open. It shows them as they were when it started; press Refresh snapshot there to add later edits.',
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Open your review against origin/main' }),
    );
    await waitFor(() => expect(window.location.hash).toBe('#/session/5'));
    expect(posted(fetchMock, '/api/local-sessions')).toEqual([{ repo: REPO, base: 'origin/main' }]);
  });

  it('goes back to starting a review when another base is typed', async () => {
    await openForm([openReview]);

    await typeBase('main');

    expect(screen.getByRole('button', { name: 'Start reviewing my changes' })).toBeTruthy();
    expect(screen.queryByText(REUSE_LINE)).toBeNull();
  });

  it('matches a base typed with spaces around it', async () => {
    await openForm([openReview]);

    await typeBase('  origin/main  ');

    expect(
      screen.getByRole('button', { name: 'Open your review against origin/main' }),
    ).toBeTruthy();
    expect(screen.getByText(REUSE_LINE)).toBeTruthy();
  });

  it("does not count a PR review or another repo's local review", async () => {
    await openForm([
      aSession({ id: 6, kind: 'pr', repo: REPO, baseRef: 'origin/main' }),
      aSession({
        id: 7,
        kind: 'local',
        repo: '/dev/elsewhere',
        baseRef: 'origin/main',
      }),
    ]);

    expect(screen.getByRole('button', { name: 'Start reviewing my changes' })).toBeTruthy();
    expect(screen.queryByText(REUSE_LINE)).toBeNull();
  });
});
