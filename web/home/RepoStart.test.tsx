import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { PrPage, PrSummary, RepoPrs, Session } from '../api';
import { App } from '../App';
import { aPr, aRepoPrs, aSession } from '../testing/builders';

// The repo page (#76) driven from the top-level App: its lists, the search and a pasted PR URL.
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

// The repo page's reads; session creation is only checked by what the UI sends.
function stubApi({
  lists = () => Response.json(LISTS),
  search = () => Response.json(page([aPr({ number: 8, title: 'Fix bug', author: 'hubot' })])),
  sessions = [
    aSession({ id: 3, repo: REPO, prNumber: 2 }),
    aSession({ id: 4, repo: '/dev/elsewhere', prNumber: 1 }),
  ],
}: {
  lists?: () => Response;
  search?: (q: string) => Response;
  sessions?: Session[];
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
    if (route === `GET /api/local-bases?${repoQuery}`) {
      return Response.json({ defaultBase: 'origin/main', branch: 'mywork', branches: ['main'] });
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
const searched = (f: ReturnType<typeof stubApi>) =>
  f.mock.calls.some(([u]) => u.startsWith('/api/prs?'));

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

describe('repo page lists', () => {
  it('shows my PRs with feedback waiting, my review requests and all my open PRs', async () => {
    await openRepo();

    expect(titles(await list('Feedback waiting'))).toEqual(['#1 Waiting on me']);
    expect(titles(await list('Review requested'))).toEqual(['#7 Add feature']);
    expect(titles(await list('My open PRs'))).toEqual(['#1 Waiting on me', '#2 Quiet']);
  });

  it('says when a list is capped', async () => {
    await openRepo();
    await list('Review requested');

    expect(screen.getByText('Showing 1 of 240')).toBeTruthy();
    expect(screen.queryByText(/Showing 2 of/)).toBeNull();
  });

  it('marks the PRs that have an open session in this repo', async () => {
    await openRepo();

    const [waiting, quiet] = within(await list('My open PRs')).getAllByRole('button');
    expect(quiet && within(quiet).queryByText('Open session')).toBeTruthy();
    // Session 4 is on PR #1 of another repo.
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

  it('opens a listed PR', async () => {
    const fetchMock = await openRepo();

    await userEvent.click(within(await list('Review requested')).getByRole('button'));
    await waitFor(() =>
      expect(posted(fetchMock, '/api/sessions')).toEqual([{ repo: REPO, pr: 7 }]),
    );
  });

  it('has no filter chips, no separate PR URL box and no tabs', async () => {
    await openRepo();
    await list('My open PRs');

    expect(screen.queryByRole('group', { name: 'Filter PRs' })).toBeNull();
    expect(screen.queryByLabelText('PR URL or number')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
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
    // The lists give way to the results until the search is cleared.
    expect(screen.queryByRole('list', { name: 'My open PRs' })).toBeNull();

    await userEvent.click(within(results).getByRole('button'));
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

  it('says when a search result is capped', async () => {
    await openRepo({ search: () => Response.json(page([aPr()], 300)) });
    await searchFor('fix');
    await list('Search results');
    expect(screen.getByText('Showing 1 of 300')).toBeTruthy();
  });

  it('opens a pasted PR URL', async () => {
    const fetchMock = await openRepo();
    const url = 'https://github.com/acme/other/pull/42';

    await searchFor(url);
    await waitFor(() =>
      expect(posted(fetchMock, '/api/sessions')).toEqual([{ repo: REPO, pr: url }]),
    );
    expect(searched(fetchMock)).toBe(false);
  });

  it('says plainly what to type for an empty search, without searching', async () => {
    const fetchMock = await openRepo();
    await list('My open PRs');

    await searchFor(' '.repeat(3));
    expect(screen.getByText('Type an author, title or PR number, or paste a PR URL.')).toBeTruthy();
    expect(searched(fetchMock)).toBe(false);
  });

  it('says plainly when no open PR has that number, or matches the text', async () => {
    await openRepo({ search: () => Response.json(page([])) });

    await searchFor('#99');
    expect(await screen.findByText('No open PR #99 in this repo.')).toBeTruthy();
    await searchFor('nothing like it');
    expect(await screen.findByText('No open PR matches “nothing like it”.')).toBeTruthy();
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
});
