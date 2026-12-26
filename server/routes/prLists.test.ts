import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { PrPage, RepoPrs } from '../github/github';
import { type Exec, exec } from '../infra/exec';
import {
  fakeComment,
  type FakeGitHub,
  fakeGitHub,
  fakePr,
  fakeThread,
} from '../testing/fakeGitHub';
import { type FixtureRepo, makeFixtureRepo, makeTempHome } from '../testing/fixtures';
import { testApp } from '../testing/testApp';

let tmp: string;
let root: string;
let home: string;
let removeTmp: () => void;
let fixture: FixtureRepo;

beforeEach(async () => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
  fixture = await makeFixtureRepo(tmp, join(root, 'widgets'));
});

afterEach(() => {
  removeTmp();
});

async function openApp(github: FakeGitHub) {
  const app = testApp({ home, roots: [root], github });
  await app.inject({ method: 'POST', url: '/api/repos/open', payload: { path: fixture.path } });
  return app;
}

async function repoPrs(github: FakeGitHub): Promise<RepoPrs> {
  const app = await openApp(github);
  const res = await app.inject({
    method: 'GET',
    url: `/api/repo-prs?repo=${encodeURIComponent(fixture.path)}`,
  });
  await app.close();
  expect(res.statusCode).toBe(200);
  return res.json<RepoPrs>();
}

const numbers = (list: { number: number }[]) => list.map((p) => p.number);

describe('GET /api/repo-prs', () => {
  it('lists my open PRs, and those with feedback waiting, from one GitHub call', async () => {
    const github = fakeGitHub({
      prs: [
        fakePr({ number: 1, author: 'me' }),
        fakePr({ number: 2, author: 'me' }),
        fakePr({ number: 3, author: 'me' }),
        fakePr({ number: 4, author: 'me' }),
        fakePr({ number: 5, author: 'me' }),
        fakePr({ number: 6, author: 'me' }),
        fakePr({ number: 7, author: 'octocat' }),
      ],
    });
    const reviewer = fakeComment('1', 'octocat', 'Why?');
    const mine = fakeComment('2', 'ME', 'Because.', 1);
    github.threads.set(1, [fakeThread('A', [mine, fakeComment('3', 'octocat', 'Still?', 2)])]);
    github.threads.set(2, [fakeThread('B', [reviewer, mine])]);
    github.threads.set(3, [fakeThread('C', [reviewer], { resolved: true })]);
    github.threads.set(4, [
      fakeThread('D', [fakeComment('4', 'copilot[bot]', 'Nit')], { outdated: true }),
    ]);
    github.threads.set(5, [fakeThread('E', [fakeComment('5', null, 'Hm')])]);
    github.threads.set(7, [fakeThread('F', [reviewer])]);

    const prs = await repoPrs(github);

    expect(numbers(prs.feedbackWaiting)).toEqual([1, 4, 5]);
    expect(numbers(prs.mine.prs)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(prs.mine.total).toBe(6);
    expect(github.calls.filter((c) => c.op === 'myPrs')).toHaveLength(1);
    expect(github.calls.some((c) => c.op === 'reviewThreads')).toBe(false);
  });

  it('lists the PRs where my review was requested, capped at 100 with the total', async () => {
    const github = fakeGitHub({
      prs: Array.from({ length: 120 }, (_, i) => fakePr({ number: i + 1 })),
    });
    for (let n = 1; n <= 105; n++) github.requested.add(n);

    const { requested } = await repoPrs(github);

    expect(requested.prs).toHaveLength(100);
    expect(requested.total).toBe(105);
  });

  it("asks GitHub for the viewer's login once for the life of the server", async () => {
    const github = fakeGitHub();
    const app = await openApp(github);
    const url = `/api/repo-prs?repo=${encodeURIComponent(fixture.path)}`;
    await app.inject({ method: 'GET', url });
    await app.inject({ method: 'GET', url });
    await app.close();

    expect(github.calls.filter((c) => c.op === 'viewer')).toHaveLength(1);
  });

  it('asks for the login again after a failure', async () => {
    const github = fakeGitHub();
    github.fail.viewer = new Error('gh: not logged in');
    const app = await openApp(github);
    const url = `/api/repo-prs?repo=${encodeURIComponent(fixture.path)}`;
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(500);
    delete github.fail.viewer;
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);
    await app.close();
  });

  it.each([
    [
      'no remote',
      'no git remotes found',
      'This repo has no GitHub remote, so it has no PRs. Add one with `git remote add origin <GitHub URL>` to review its PRs; you can still review your local changes.',
    ],
    [
      'only remotes on hosts gh is not logged in to',
      'none of the git remotes configured for this repository point to a known GitHub host. To tell gh about a new GitHub host, please use `gh auth login`',
      "None of this repo's remotes is on a GitHub host gh is logged in to. For GitHub Enterprise, run `gh auth login --hostname <host>`; otherwise add a github.com remote. You can still review your local changes.",
    ],
  ])(
    'answers the PR lists and every search with a note saying why when the repo has %s, and still refuses to start a PR',
    async (_, stderr, message) => {
      const app = await appWithGhFailing(stderr);
      const answers = await Promise.all(
        [
          `/api/repo-prs?repo=${encodeURIComponent(fixture.path)}`,
          ...['fix', '#3', 'https://github.com/a/b/pull/3'].map(
            (q) => `/api/prs?repo=${encodeURIComponent(fixture.path)}&q=${encodeURIComponent(q)}`,
          ),
        ].map((url) => app.inject({ method: 'GET', url })),
      );
      const started = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        payload: { repo: fixture.path, pr: 7 },
      });
      await app.close();

      for (const reply of answers) {
        expect(reply.statusCode).toBe(200);
        expect(reply.json<unknown>()).toEqual({ noGitHubRemote: message });
      }
      expect(started.statusCode).toBe(409);
      expect(started.json<{ error: string }>().error).toBe(message);
    },
  );

  it('still answers an error when gh fails for any other reason, when listing and when searching', async () => {
    const app = await appWithGhFailing('HTTP 502: Bad Gateway (https://api.github.com/graphql)');
    const replies = await Promise.all(
      [
        `/api/repo-prs?repo=${encodeURIComponent(fixture.path)}`,
        `/api/prs?repo=${encodeURIComponent(fixture.path)}&q=fix`,
      ].map((url) => app.inject({ method: 'GET', url })),
    );
    await app.close();

    for (const reply of replies) {
      expect(reply.statusCode).toBe(500);
      expect(reply.json<unknown>()).not.toHaveProperty('noGitHubRemote');
    }
  });
});

async function appWithGhFailing(stderr: string) {
  const ghFails: Exec = async (cmd, args, opts) => {
    if (cmd !== 'gh') return exec(cmd, args, opts);
    if (args[0] === 'api') return { stdout: JSON.stringify({ login: 'me' }), stderr: '' };
    throw Object.assign(new Error(`Command failed: gh ${args.join(' ')}`), {
      stdout: '',
      stderr: `${stderr}\n`,
    });
  };
  const app = testApp({ home, roots: [root], exec: ghFails });
  await app.inject({ method: 'POST', url: '/api/repos/open', payload: { path: fixture.path } });
  return app;
}

describe('GET /api/prs', () => {
  const search = async (github: FakeGitHub, q: string) => {
    const app = await openApp(github);
    const res = await app.inject({
      method: 'GET',
      url: `/api/prs?repo=${encodeURIComponent(fixture.path)}&q=${encodeURIComponent(q)}`,
    });
    await app.close();
    return res;
  };
  const github = () =>
    fakeGitHub({
      prs: [
        fakePr({ number: 7, title: 'Add feature', author: 'octocat' }),
        fakePr({ number: 8, title: 'Fix bug', author: 'hubot' }),
        fakePr({ number: 9, title: 'Old idea', author: 'hubot', open: false }),
        fakePr({ number: 6, title: 'Review #1 follow-ups', author: 'octocat' }),
      ],
    });

  it.each([
    ['author', 'hubot', [8]],
    ['title', 'feature', [7]],
    ['number', '8', [8]],
    ['#number', '#8', [8]],
    ['closed PR number', '9', []],
    ['nothing', '99', []],
    ['number with no PR, though a title has it', '1', []],
    ['#number with no PR, though a title has it', '#1', []],
    ['part of a word in the title', 'e', [7, 6]],
    ['part of a word in the title, any case', 'FEAT', [7]],
    ['PR URL', 'https://github.com/acme/widgets/pull/8', [8]],
    ['PR URL to one of its tabs, any case', 'https://github.com/Acme/Widgets/pull/8/files', [8]],
    ['closed PR URL', 'https://github.com/acme/widgets/pull/9', []],
  ])('finds open PRs by %s', async (_, q, found) => {
    const res = await search(github(), q);
    expect(res.statusCode).toBe(200);
    const page = res.json<PrPage>();
    expect(numbers(page.prs)).toEqual(found);
    expect(page.total).toBe(found.length);
  });

  it('passes the search text through as text, whatever it looks like', async () => {
    const gh = github();
    await search(gh, '  --repo evil/x ');
    expect(gh.calls.filter((c) => c.op === 'openPrs').map((c) => c.args)).toContainEqual([
      fixture.path,
      { q: '--repo evil/x' },
    ]);
  });

  it.each([
    ['an empty search', ''],
    ['a blank one', ' '.repeat(3)],
  ])('answers %s with a plain message, without asking GitHub', async (_, q) => {
    const gh = github();
    const res = await search(gh, q);
    expect(res.statusCode).toBe(400);
    expect(res.json<unknown>()).toEqual({ error: 'Type an author, title or PR number to search' });
    expect(gh.calls.some((c) => c.op === 'openPrs')).toBe(false);
  });

  it('says why a PR number could not be looked up, rather than that there is no such PR', async () => {
    const gh = github();
    gh.fail.pr = new Error('error connecting to api.github.com');
    const res = await search(gh, '#8');
    expect(res.statusCode).toBe(502);
    expect(res.json<unknown>()).toEqual({
      error: 'Could not look up PR #8 on GitHub: error connecting to api.github.com',
    });
  });

  it('refuses a PR URL for another repo, saying whose it is', async () => {
    const res = await search(github(), 'https://github.com/evil/other/pull/8');
    expect(res.statusCode).toBe(400);
    expect(res.json<unknown>()).toEqual({ error: 'PR URL is for evil/other, not acme/widgets' });
  });

  it('400s on search text over 200 characters', async () => {
    expect((await search(github(), 'x'.repeat(201))).statusCode).toBe(400);
  });
});
