import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openDb } from '../infra/db';
import { type Exec, exec as realExec } from '../infra/exec';
import { type FakeGitHub, fakeGitHub, fakePr } from '../testing/fakeGitHub';
import {
  createSessionAndWait,
  type FixtureRepo,
  listAgents,
  makeFixtureRepo,
  makeTempHome,
  runGit,
  settleSession,
  waitUntil,
} from '../testing/fixtures';
import { testApp } from '../testing/testApp';
import type { Session } from './session';

let tmp: string;
let home: string;
let root: string;
let removeTmp: () => void;
let fixture: FixtureRepo;

beforeEach(async () => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
  fixture = await makeFixtureRepo(tmp, join(root, 'widgets'));
});

afterEach(() => {
  removeTmp();
});

const prGitHub = () =>
  fakeGitHub({ prs: [fakePr({ additions: 12, deletions: 3, changedFiles: 2 })] });

async function openApp(github: FakeGitHub = prGitHub(), exec: Exec = realExec) {
  const app = testApp({
    home,
    roots: [root],
    github,
    exec,
    now: () => new Date('2026-11-28T12:00:00.000Z'),
  });
  const res = await app.inject({
    method: 'POST',
    url: '/api/repos/open',
    payload: { path: fixture.path },
  });
  expect(res.statusCode).toBe(200);
  return { app, github };
}

type App = FastifyInstance;

async function createSession(app: App, pr: string | number) {
  return app.inject({ method: 'POST', url: '/api/sessions', payload: { repo: fixture.path, pr } });
}

const settle = (app: App, id: number) => settleSession(app, id);
const createAndWait = (app: App, pr: string | number) =>
  createSessionAndWait(app, fixture.path, pr);

const STEPS = [
  'Resolving PR',
  'Fetching PR head',
  'Fetching base branch',
  'Computing merge-base',
  'Creating worktree',
];

describe('POST /api/sessions', () => {
  it('returns at once in a creating state with every step pending', async () => {
    const { app } = await openApp();

    const res = await createSession(app, 7);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ prNumber: 7, status: 'creating', error: null });
    expect(res.json<Session>().steps.map((s) => s.label)).toEqual(STEPS);
    await app.close();
  });

  it('fetches the PR head, adds a worktree at that SHA, and stores base/head SHAs', async () => {
    const { app } = await openApp();

    const session = await createAndWait(app, 7);

    const worktree = join(home, 'worktrees', 'widgets-1-7');
    expect(session).toMatchObject({
      repo: fixture.path,
      prNumber: 7,
      title: 'Add feature',
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      worktreePath: worktree,
      status: 'open',
      createdAt: '2026-11-28T12:00:00.000Z',
      closedAt: null,
      error: null,
      worktreeOk: true,
    });
    expect(session.steps).toEqual(
      STEPS.map((label) => ({
        label,
        status: 'done',
        startedAt: '2026-11-28T12:00:00.000Z',
        finishedAt: '2026-11-28T12:00:00.000Z',
      })),
    );
    expect(await runGit(worktree, 'rev-parse', 'HEAD')).toBe(fixture.headSha);
    expect(existsSync(join(worktree, 'feature.ts'))).toBe(true);
    await app.close();
  });

  it.each([
    ['a PR URL', 'https://github.com/acme/widgets/pull/7'],
    ['a #number', '#7'],
    ['a number string', ' 7 '],
  ])('accepts %s', async (_label, pr) => {
    const { app } = await openApp();
    expect(await createAndWait(app, pr)).toMatchObject({ prNumber: 7, headSha: fixture.headSha });
    await app.close();
  });

  it.each([
    ['a URL for another repo', 'https://github.com/other/thing/pull/7'],
    ['garbage', 'not a pr'],
  ])('rejects %s', async (_label, pr) => {
    const { app } = await openApp();
    const res = await createSession(app, pr);
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('returns the existing open session instead of creating a second one for the same PR', async () => {
    const { app } = await openApp();
    const creating = (await createSession(app, 7)).json<Session>();
    expect((await createSession(app, 7)).json<Session>().id).toBe(creating.id);
    const first = await settle(app, creating.id);
    const second = await createSession(app, 7);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first);
    await app.close();
  });

  it('waits for a closing session of the same PR to close, then makes a new one', async () => {
    let removing = () => {};
    const closeUnderway = new Promise<void>((r) => (removing = r));
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { app } = await openApp(prGitHub(), async (cmd, args, opts) => {
      if (cmd === 'git' && args[0] === 'worktree' && args[1] === 'remove') {
        removing();
        await gate;
      }
      return realExec(cmd, args, opts);
    });
    const first = await createAndWait(app, 7);
    const closing = app.inject({ method: 'POST', url: `/api/sessions/${first.id}/close` });
    await closeUnderway;

    const starting = createAndWait(app, 7);
    release();
    await closing;
    const again = await starting;

    expect(again).toMatchObject({ status: 'open', worktreeOk: true });
    expect(again.id).not.toBe(first.id);
    await app.close();
  });
});

describe('GET /api/sessions', () => {
  it('lists open sessions, which survive a restart and can be resumed by id', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);
    await app.close();

    const restarted = testApp({ home, roots: [root], github: prGitHub() });
    const list = await restarted.inject({ method: 'GET', url: '/api/sessions' });
    expect(list.json()).toEqual([created]);
    const one = await restarted.inject({ method: 'GET', url: `/api/sessions/${created.id}` });
    expect(one.json()).toEqual(created);
    expect((await restarted.inject({ method: 'GET', url: '/api/sessions/999' })).statusCode).toBe(
      404,
    );
    await restarted.close();
  });

  it('links a PR session to the PR on GitHub', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);
    expect(created.prUrl).toBe('https://github.com/acme/widgets/pull/7');
    await app.close();
  });
});

describe('POST /api/sessions/:id/close', () => {
  it('removes the worktree and marks the session closed', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);

    const res = await app.inject({ method: 'POST', url: `/api/sessions/${created.id}/close` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: created.id,
      status: 'closed',
      closedAt: '2026-11-28T12:00:00.000Z',
    });
    expect(existsSync(created.worktreePath)).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/sessions' })).json()).toEqual([]);

    // The same PR can be reviewed again in a fresh session.
    const again = await createAndWait(app, 7);
    expect(again).toMatchObject({ status: 'open', worktreePath: created.worktreePath });
    expect(again.id).not.toBe(created.id);
    await app.close();
  });
});

describe('session creation failures', () => {
  it('reports the failing step and its error, and a retry creates a new session', async () => {
    const { app, github } = await openApp();
    github.fail.pr = new Error('gh: HTTP 502');

    const failed = await createAndWait(app, 7);

    expect(failed).toMatchObject({ status: 'failed', error: 'gh: HTTP 502', worktreeOk: false });
    expect(failed.steps.map((s: { status: string }) => s.status)).toEqual([
      'failed',
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
    expect((await app.inject({ method: 'GET', url: '/api/sessions' })).json()).toEqual([]);

    delete github.fail.pr;
    const retried = await createAndWait(app, 7);
    expect(retried).toMatchObject({ status: 'open', headSha: fixture.headSha });
    expect(retried.id).not.toBe(failed.id);
    await app.close();
  });

  it('fails at "Fetching PR head" when the PR ref is missing on the remote', async () => {
    const { app, github } = await openApp();
    github.prs.set(99, fakePr({ number: 99 }));
    const failed = await createAndWait(app, 99);
    expect(failed.status).toBe('failed');
    expect(failed.steps.find((s) => s.status === 'failed')?.label).toBe('Fetching PR head');
    expect(failed.error).toContain('refs/pull/99/head');
    await app.close();
  });

  it('cleans up the worktree path when "Creating worktree" fails, so a retry succeeds', async () => {
    const { app } = await openApp();
    const worktree = join(home, 'worktrees', 'widgets-1-7');
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, 'leftover.txt'), 'x');

    const failed = await createAndWait(app, 7);

    expect(failed.status).toBe('failed');
    expect(failed.steps.at(-1)).toMatchObject({ label: 'Creating worktree', status: 'failed' });
    expect(existsSync(worktree)).toBe(false);
    expect(await createAndWait(app, 7)).toMatchObject({ status: 'open', worktreeOk: true });
    await app.close();
  });
});

describe('interrupted creation', () => {
  it('marks a session still creating at startup as failed and removes its half-made worktree', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);
    await app.close();
    // Simulate the server dying during `git worktree add`: row still creating, checkout without .git.
    const db = openDb(home);
    const steps = created.steps.map((s: object, i: number) =>
      i === 4 ? { ...s, status: 'active', finishedAt: null } : s,
    );
    db.prepare(`UPDATE sessions SET status = 'creating', steps = ? WHERE id = ?`).run(
      JSON.stringify(steps),
      created.id,
    );
    db.close();
    rmSync(join(created.worktreePath, '.git'));

    const restarted = testApp({ home, roots: [root], github: prGitHub() });
    const s = (
      await restarted.inject({ method: 'GET', url: `/api/sessions/${created.id}` })
    ).json<Session>();

    expect(s).toMatchObject({ status: 'failed', error: 'Interrupted by a server restart' });
    expect(s.steps.at(-1)).toMatchObject({ label: 'Creating worktree', status: 'failed' });
    expect(existsSync(created.worktreePath)).toBe(false);
    expect(await runGit(fixture.path, 'worktree', 'list', '--porcelain')).not.toContain(
      created.worktreePath,
    );
    expect(await createAndWait(restarted, 7)).toMatchObject({ status: 'open', worktreeOk: true });
    await restarted.close();
  });

  it('flags an open session whose worktree is broken, and closing it cleans up so the PR can be recreated', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);
    rmSync(join(created.worktreePath, '.git'));

    const s = (
      await app.inject({ method: 'GET', url: `/api/sessions/${created.id}` })
    ).json<unknown>();
    expect(s).toMatchObject({ status: 'open', worktreeOk: false });

    const closed = await app.inject({ method: 'POST', url: `/api/sessions/${created.id}/close` });
    expect(closed.statusCode).toBe(200);
    expect(existsSync(created.worktreePath)).toBe(false);
    expect(await createAndWait(app, 7)).toMatchObject({ status: 'open', worktreeOk: true });
    await app.close();
  });
});

describe('POST /api/sessions/:id/worktree', () => {
  const MISSING_SHA = '1234567890123456789012345678901234567890';

  function recordingExec() {
    const calls: string[][] = [];
    const exec: Exec = (cmd, args, opts) => {
      if (cmd === 'git') calls.push(args);
      return realExec(cmd, args, opts);
    };
    const ran = (...prefix: string[]) =>
      calls.some((args) => prefix.every((p, i) => args[i] === p));
    return { exec, calls, ran };
  }

  const rebuild = (app: App, id: number) =>
    app.inject({ method: 'POST', url: `/api/sessions/${id}/worktree` });
  const get = async (app: App, id: number) =>
    (await app.inject({ method: 'GET', url: `/api/sessions/${id}` })).json<Session>();

  function setHead(id: number, headSha: string) {
    const db = openDb(home);
    db.prepare('UPDATE sessions SET head_sha = ? WHERE id = ?').run(headSha, id);
    db.close();
  }

  async function pushUnfetchedCommit() {
    const seed = join(tmp, 'seed');
    await runGit(seed, 'checkout', 'feature');
    writeFileSync(join(seed, 'feature.ts'), 'export const x = 2;\n');
    await runGit(seed, 'commit', '-am', 'more');
    const sha = await runGit(seed, 'rev-parse', 'HEAD');
    await runGit(seed, 'push', join(tmp, 'origin.git'), 'feature:refs/pull/70/head');
    return sha;
  }

  async function createLocalSession(app: App) {
    writeFileSync(join(fixture.path, 'local.ts'), 'export const mine = 1;\n');
    const res = await app.inject({
      method: 'POST',
      url: '/api/local-sessions',
      payload: { repo: fixture.path },
    });
    expect(res.statusCode).toBe(200);
    return settle(app, res.json<Session>().id);
  }

  it('rebuilds a deleted worktree at the head, keeping the session, its drafts and its runs', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);
    await app.inject({
      method: 'POST',
      url: `/api/sessions/${created.id}/drafts`,
      payload: { file: 'feature.ts', line: 1, body: 'Hm' },
    });
    await app.inject({ method: 'POST', url: `/api/sessions/${created.id}/agents/security/run` });
    await waitUntil(async () =>
      (await listAgents(app, created.id)).every(
        (r) => r.status !== 'queued' && r.status !== 'working',
      ),
    );
    const drafts = (
      await app.inject({ method: 'GET', url: `/api/sessions/${created.id}/drafts` })
    ).json<unknown[]>();
    const runs = await listAgents(app, created.id);
    expect([drafts.length, runs.length]).toEqual([1, 1]);
    rmSync(created.worktreePath, { recursive: true, force: true });

    const res = await rebuild(app, created.id);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: created.id, status: 'open', worktreeOk: true });
    expect(await runGit(created.worktreePath, 'rev-parse', 'HEAD')).toBe(fixture.headSha);
    expect(
      (await app.inject({ method: 'GET', url: `/api/sessions/${created.id}/drafts` })).json(),
    ).toEqual(drafts);
    expect(await listAgents(app, created.id)).toEqual(runs);
    await app.close();
  });

  it('fetches a PR head missing from the repo, then rebuilds at it', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);
    const head = await pushUnfetchedCommit();
    setHead(created.id, head);
    rmSync(created.worktreePath, { recursive: true, force: true });

    const res = await rebuild(app, created.id);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: created.id, worktreeOk: true, headSha: head });
    expect(await runGit(created.worktreePath, 'rev-parse', 'HEAD')).toBe(head);
    await app.close();
  });

  it('answers 409 and changes nothing when a PR head is gone from the repo and the remote', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);
    setHead(created.id, MISSING_SHA);
    rmSync(created.worktreePath, { recursive: true, force: true });
    const before = await get(app, created.id);

    const res = await rebuild(app, created.id);

    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: string }>().error).toBeTruthy();
    expect(await get(app, created.id)).toEqual(before);
    expect(existsSync(created.worktreePath)).toBe(false);
    await app.close();
  });

  it('answers 409 for a local session whose head is gone, without trying a fetch', async () => {
    const git = recordingExec();
    const { app } = await openApp(prGitHub(), git.exec);
    const created = await createLocalSession(app);
    setHead(created.id, MISSING_SHA);
    rmSync(created.worktreePath, { recursive: true, force: true });
    git.calls.length = 0;

    const res = await rebuild(app, created.id);

    expect(res.statusCode).toBe(409);
    expect(git.ran('fetch')).toBe(false);
    expect(existsSync(created.worktreePath)).toBe(false);
    await app.close();
  });

  it('cleans up a half-made worktree before rebuilding it', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);
    rmSync(join(created.worktreePath, '.git'));
    writeFileSync(join(created.worktreePath, 'leftover.txt'), 'x');

    const res = await rebuild(app, created.id);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ worktreeOk: true });
    expect(existsSync(join(created.worktreePath, 'leftover.txt'))).toBe(false);
    expect(await runGit(created.worktreePath, 'rev-parse', 'HEAD')).toBe(fixture.headSha);
    await app.close();
  });

  it('does no git work for a healthy worktree', async () => {
    const git = recordingExec();
    const { app } = await openApp(prGitHub(), git.exec);
    const created = await createAndWait(app, 7);
    git.calls.length = 0;

    const res = await rebuild(app, created.id);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: created.id, worktreeOk: true });
    expect(git.ran('worktree', 'add')).toBe(false);
    await app.close();
  });

  it('answers 404 for a closed session and for an unknown one', async () => {
    const { app } = await openApp();
    const created = await createAndWait(app, 7);
    await app.inject({ method: 'POST', url: `/api/sessions/${created.id}/close` });

    expect((await rebuild(app, created.id)).statusCode).toBe(404);
    expect((await rebuild(app, 999)).statusCode).toBe(404);
    await app.close();
  });

  it('waits for a close underway and then refuses', async () => {
    const git = recordingExec();
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let holding = false;
    const exec: Exec = async (cmd, args, opts) => {
      if (holding && args[0] === 'worktree' && args[1] === 'prune') {
        holding = false;
        await held;
      }
      return git.exec(cmd, args, opts);
    };
    const { app } = await openApp(prGitHub(), exec);
    const created = await createAndWait(app, 7);
    rmSync(created.worktreePath, { recursive: true, force: true });
    git.calls.length = 0;
    holding = true;
    const closing = app.inject({ method: 'POST', url: `/api/sessions/${created.id}/close` });
    await waitUntil(() => !holding);

    const rebuilding = rebuild(app, created.id);
    await new Promise((r) => setTimeout(r, 200));
    expect(git.ran('worktree', 'add')).toBe(false);
    expect(existsSync(created.worktreePath)).toBe(false);

    release();
    const [res] = await Promise.all([rebuilding, closing]);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'No such open session' });
    expect(existsSync(created.worktreePath)).toBe(false);
    expect(await runGit(fixture.path, 'worktree', 'list')).not.toContain(created.worktreePath);
    await app.close();
  });

  function heldAdd() {
    const git = recordingExec();
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let armed = false;
    let reached = false;
    const exec: Exec = async (cmd, args, opts) => {
      if (armed && args[0] === 'worktree' && args[1] === 'add') {
        armed = false;
        reached = true;
        git.calls.push(args);
        await held;
        return realExec(cmd, args, opts);
      }
      return git.exec(cmd, args, opts);
    };
    const arm = () => (armed = true);
    return { git, exec, release, arm, reached: () => reached };
  }

  const adds = (calls: string[][]) =>
    calls.filter((a) => a[0] === 'worktree' && a[1] === 'add').length;

  it('two rebuilds at once rebuild once and both answer the rebuilt session', async () => {
    const hold = heldAdd();
    const { app } = await openApp(prGitHub(), hold.exec);
    const created = await createAndWait(app, 7);
    rmSync(created.worktreePath, { recursive: true, force: true });
    hold.git.calls.length = 0;
    hold.arm();

    const first = rebuild(app, created.id);
    await waitUntil(hold.reached);
    const second = rebuild(app, created.id);
    await new Promise((r) => setTimeout(r, 200));
    hold.release();
    const results = await Promise.all([first, second]);

    for (const res of results) {
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: created.id, worktreeOk: true });
    }
    expect(adds(hold.git.calls)).toBe(1);

    rmSync(created.worktreePath, { recursive: true, force: true });
    expect((await rebuild(app, created.id)).json()).toMatchObject({ worktreeOk: true });
    expect(adds(hold.git.calls)).toBe(2);
    await app.close();
  });

  it('a close that starts during a rebuild waits for it and leaves no worktree', async () => {
    const hold = heldAdd();
    const { app } = await openApp(prGitHub(), hold.exec);
    const created = await createAndWait(app, 7);
    rmSync(created.worktreePath, { recursive: true, force: true });
    hold.arm();

    const rebuilding = rebuild(app, created.id);
    await waitUntil(hold.reached);
    hold.git.calls.length = 0;
    const closing = app.inject({ method: 'POST', url: `/api/sessions/${created.id}/close` });
    await new Promise((r) => setTimeout(r, 200));
    expect(hold.git.ran('worktree', 'remove')).toBe(false);
    expect(hold.git.ran('worktree', 'prune')).toBe(false);

    hold.release();
    await Promise.all([rebuilding, closing]);
    expect(await get(app, created.id)).toMatchObject({ status: 'closed' });
    expect(existsSync(created.worktreePath)).toBe(false);
    expect(await runGit(fixture.path, 'worktree', 'list')).not.toContain(created.worktreePath);
    await app.close();
  });
});
