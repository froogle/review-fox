import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { findRepo, type RepoRow } from '../github/github';
import { type Db, openDb } from '../infra/db';
import { type Exec, exec } from '../infra/exec';
import { type FakeGitHub, fakeGitHub } from '../testing/fakeGitHub';
import { type FixtureRepo, makeFixtureRepo, runGit } from '../testing/fixtures';
import { RebaseConflict } from './rebase';
import { getSession, SessionStore } from './sessionStore';

// The Session store directly: creation, rebase, busy, close and startup recovery, against a real
// fixture repo, with agents stubbed.

let tmp: string;
let home: string;
let fixture: FixtureRepo;
let db: Db;
let repo: RepoRow;
let github: FakeGitHub;
let agentsRunning: boolean;
let cancelled: number[];
let store: SessionStore;
let storeExec: Exec;

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'review-fox-store-'));
  home = join(tmp, 'home');
  fixture = await makeFixtureRepo(tmp, join(tmp, 'widgets'));
  db = openDb(home);
  db.prepare('INSERT INTO repos (path, name) VALUES (?, ?)').run(fixture.path, 'widgets');
  const found = findRepo(db, fixture.path);
  if (!found) throw new Error('fixture repo not registered');
  repo = found;
  github = fakeGitHub();
  agentsRunning = false;
  cancelled = [];
  storeExec = exec;
  store = new SessionStore({
    db,
    exec: (cmd, args, opts) => storeExec(cmd, args, opts),
    github,
    home,
    now: () => new Date('2026-11-28T12:00:00.000Z'),
    agents: {
      latest: () => [],
      running: () => agentsRunning,
      cancelSession: (id) => {
        cancelled.push(id);
      },
      reviewOnOpen: () => Promise.resolve(),
    },
    reviewOnOpen: false,
  });
});

afterEach(async () => {
  await store.settled();
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

const storedSession = async (id: number) => {
  const session = await getSession(db, id);
  if (!session) throw new Error(`no session ${id}`);
  return session;
};

const createPr = async () => {
  const { id } = await store.create(repo, { kind: 'pr', prNumber: 7 });
  await store.settled();
  return storedSession(id);
};

function holdWorktreeAdd() {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let reached = () => {};
  const atWorktree = new Promise<void>((r) => (reached = r));
  storeExec = async (cmd, args, opts) => {
    if (cmd === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      reached();
      await gate;
    }
    return exec(cmd, args, opts);
  };
  return { atWorktree, release };
}

async function addSameNamedRepo() {
  const other = await makeFixtureRepo(join(tmp, 'other'), join(tmp, 'other', 'widgets'));
  db.prepare('INSERT INTO repos (path, name) VALUES (?, ?)').run(other.path, 'widgets');
  const found = findRepo(db, other.path);
  if (!found) throw new Error('second fixture repo not registered');
  return found;
}

async function pushToPr() {
  const seed = join(tmp, 'seed');
  await runGit(seed, 'checkout', 'feature');
  writeFileSync(join(seed, 'more.ts'), 'export const y = 2;\n');
  await runGit(seed, 'add', '-A');
  await runGit(seed, 'commit', '-m', 'more');
  await runGit(seed, 'push', '--force', join(tmp, 'origin.git'), 'feature:refs/pull/7/head');
  return runGit(seed, 'rev-parse', 'HEAD');
}

describe('SessionStore', () => {
  it('creates a PR session step by step up to open at the PR head; the same PR again is the same session', async () => {
    const creating = await store.create(repo, { kind: 'pr', prNumber: 7 });
    expect(creating).toMatchObject({ kind: 'pr', status: 'creating' });
    expect(creating.steps.map((s) => s.status)).toEqual([
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
    expect((await store.create(repo, { kind: 'pr', prNumber: 7 })).id).toBe(creating.id);

    await store.settled();
    const open = await storedSession(creating.id);
    expect(open).toMatchObject({
      status: 'open',
      title: 'Add feature',
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      worktreeOk: true,
    });
    expect(open.worktreePath).toBe(join(home, 'worktrees', 'widgets-7'));
    expect(open.steps.every((s) => s.status === 'done')).toBe(true);
  });

  it('creates a local session from a snapshot of the working tree, its worktree named by id', async () => {
    writeFileSync(join(fixture.path, 'wip.ts'), 'export const wip = 1;\n');
    const { id } = await store.create(repo, { kind: 'local', baseRef: 'origin/main' });
    await store.settled();

    const s = await storedSession(id);
    expect(s).toMatchObject({
      kind: 'local',
      status: 'open',
      baseRef: 'origin/main',
      worktreeOk: true,
    });
    expect(s.worktreePath).toBe(join(home, 'worktrees', `widgets-local-${id}`));
    expect(existsSync(join(s.worktreePath, 'wip.ts'))).toBe(true);
  });

  it('fails the session at the failing step and leaves no worktree', async () => {
    github.fail.pr = new Error('gh: HTTP 502');
    const s = await createPr();
    expect(s).toMatchObject({ status: 'failed', error: 'gh: HTTP 502' });
    expect(s.steps[0]).toMatchObject({ status: 'failed', finishedAt: '2026-11-28T12:00:00.000Z' });
    expect(existsSync(s.worktreePath)).toBe(false);
  });

  it("a failed open of a same-named repo's PR leaves the other session's worktree alone", async () => {
    const first = await createPr();
    const otherRepo = await addSameNamedRepo();

    const { id } = await store.create(otherRepo, { kind: 'pr', prNumber: 7 });
    await store.settled();

    expect(await storedSession(id)).toMatchObject({ status: 'failed' });
    expect(await storedSession(first.id)).toMatchObject({ status: 'open', worktreeOk: true });
  });

  it('two same-named repos opening the same PR at once: one opens with its worktree, the other fails', async () => {
    const otherRepo = await addSameNamedRepo();

    const [a, b] = await Promise.all([
      store.create(repo, { kind: 'pr', prNumber: 7 }),
      store.create(otherRepo, { kind: 'pr', prNumber: 7 }),
    ]);
    await store.settled();

    const sessions = [await storedSession(a.id), await storedSession(b.id)];
    expect(sessions.map((s) => s.status).toSorted((x, y) => x.localeCompare(y))).toEqual([
      'failed',
      'open',
    ]);
    expect(sessions.find((s) => s.status === 'open')).toMatchObject({ worktreeOk: true });
  });

  it('a failed open removes a checkout at its path that no session owns, so a retry opens', async () => {
    await runGit(tmp, 'clone', fixture.path, join(home, 'worktrees', 'widgets-7'));

    const { id: failedId } = await store.create(repo, { kind: 'pr', prNumber: 7 });
    await store.settled();
    expect(await storedSession(failedId)).toMatchObject({ status: 'failed' });

    const { id } = await store.create(repo, { kind: 'pr', prNumber: 7 });
    await store.settled();
    expect(await storedSession(id)).toMatchObject({ status: 'open', worktreeOk: true });
  });

  it("rebases to the PR's new head, busy 'rebasing' until it finishes", async () => {
    const s = await createPr();
    const newHead = await pushToPr();

    const running = await store.rebase(s);
    expect(running.rebase).toMatchObject({ status: 'running', fromHead: fixture.headSha });
    expect(store.busy(running)).toBe('rebasing');
    await expect(store.rebase(running)).rejects.toThrow(RebaseConflict);

    await store.settled();
    const after = await storedSession(s.id);
    expect(after).toMatchObject({
      headSha: newHead,
      rebase: { status: 'done', result: { toHead: newHead } },
    });
    expect(await runGit(s.worktreePath, 'rev-parse', 'HEAD')).toBe(newHead);
    expect(store.busy(after)).toBeNull();
  });

  it('starts one rebase when two requests hold the same pre-rebase session', async () => {
    const s = await createPr();
    await pushToPr();

    const [a, b] = await Promise.all([storedSession(s.id), storedSession(s.id)]);
    await store.rebase(a);
    expect(store.busy(b)).toBe('rebasing');
    await expect(store.rebase(b)).rejects.toThrow(RebaseConflict);
    expect(() => store.dismissRebase(b)).toThrow(RebaseConflict);
    await store.settled();
  });

  it("is busy 'agents' while any agent runs, and refuses to rebase then", async () => {
    const s = await createPr();
    agentsRunning = true;
    expect(store.busy(s)).toBe('agents');
    await expect(store.rebase(s)).rejects.toThrow('Wait for the running agents to finish');
  });

  it('recovers at startup: a creation fails and loses its worktree; a rebase fails and the worktree goes back to the old head', async () => {
    const pr = await createPr();
    const { id: localId } = await store.create(repo, { kind: 'local', baseRef: 'origin/main' });
    await store.settled();
    const local = await storedSession(localId);
    // As if the server died mid-way: the local session's last step, the PR's rebase first step.
    const creating = local.steps.map((st, i) =>
      i === local.steps.length - 1 ? { ...st, status: 'active', finishedAt: null } : st,
    );
    db.prepare(`UPDATE sessions SET status = 'creating', steps = ? WHERE id = ?`).run(
      JSON.stringify(creating),
      localId,
    );
    const rebase = {
      status: 'running',
      fromHead: pr.headSha,
      steps: [{ label: 'Resolving PR', status: 'active', startedAt: null, finishedAt: null }],
      error: null,
      result: null,
    };
    db.prepare('UPDATE sessions SET rebase = ? WHERE id = ?').run(JSON.stringify(rebase), pr.id);
    await runGit(pr.worktreePath, 'checkout', '--detach', fixture.baseSha);

    await store.recover();

    const failed = await storedSession(localId);
    expect(failed).toMatchObject({ status: 'failed', error: 'Interrupted by a server restart' });
    expect(failed.steps.at(-1)).toMatchObject({
      status: 'failed',
      finishedAt: '2026-11-28T12:00:00.000Z',
    });
    expect(existsSync(local.worktreePath)).toBe(false);
    expect((await storedSession(pr.id)).rebase).toMatchObject({
      status: 'failed',
      error: 'Interrupted by a server restart',
      steps: [{ status: 'failed' }],
    });
    expect(await runGit(pr.worktreePath, 'rev-parse', 'HEAD')).toBe(pr.headSha);
  });

  it('recovers once per store: two calls at once and one after clean up a stale creation once', async () => {
    const { id } = await store.create(repo, { kind: 'local', baseRef: 'origin/main' });
    await store.settled();
    const stale = await storedSession(id);
    db.prepare(`UPDATE sessions SET status = 'creating' WHERE id = ?`).run(id);
    const worktreeCalls: string[] = [];
    storeExec = (cmd, args, opts) => {
      if (cmd === 'git' && args[0] === 'worktree') worktreeCalls.push(args[1] ?? '');
      return exec(cmd, args, opts);
    };

    await Promise.all([store.recover(), store.recover()]);
    await store.recover();

    expect(await storedSession(id)).toMatchObject({
      status: 'failed',
      error: 'Interrupted by a server restart',
    });
    expect(existsSync(stale.worktreePath)).toBe(false);
    expect(worktreeCalls).toEqual(['remove', 'prune']);
  });

  it('a later recover leaves alone a session this store is opening', async () => {
    await store.recover();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let reached = () => {};
    const atWorktree = new Promise<void>((r) => (reached = r));
    const worktreeCalls: string[] = [];
    storeExec = async (cmd, args, opts) => {
      if (cmd === 'git' && args[0] === 'worktree') worktreeCalls.push(args[1] ?? '');
      if (cmd === 'git' && args[0] === 'worktree' && args[1] === 'add') {
        reached();
        await gate;
      }
      return exec(cmd, args, opts);
    };
    const { id } = await store.create(repo, { kind: 'pr', prNumber: 7 });
    await atWorktree;

    await store.recover();
    release();
    await store.settled();

    expect(await storedSession(id)).toMatchObject({ status: 'open' });
    expect(worktreeCalls).not.toContain('remove');
  });

  it('closes: cancels the agents, removes the worktree, marks it closed; closing again changes nothing', async () => {
    const s = await createPr();
    const closed = await store.close(s.id);
    expect(cancelled).toEqual([s.id]);
    expect(closed).toMatchObject({ status: 'closed', closedAt: '2026-11-28T12:00:00.000Z' });
    expect(existsSync(s.worktreePath)).toBe(false);
    expect(await store.close(s.id)).toMatchObject({ status: 'closed' });
  });

  it('closes a creating session no store here is opening: removes its worktree, so the PR opens again', async () => {
    const stale = await createPr();
    db.prepare(`UPDATE sessions SET status = 'creating' WHERE id = ?`).run(stale.id);

    expect(await store.close(stale.id)).toMatchObject({ status: 'closed' });
    expect(existsSync(stale.worktreePath)).toBe(false);
    expect(await runGit(fixture.path, 'worktree', 'list')).not.toContain(stale.worktreePath);

    const { id } = await store.create(repo, { kind: 'pr', prNumber: 7 });
    expect(await store.opened(id)).toMatchObject({ status: 'open' });
  });

  it('a second close while one is underway waits for it, so it cannot remove the next session of the PR', async () => {
    const s = await createPr();
    let removes = 0;
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    storeExec = async (cmd, args, opts) => {
      if (args[1] === 'remove' && ++removes > 1) await held;
      return exec(cmd, args, opts);
    };
    const first = store.close(s.id);
    const second = store.close(s.id);
    await Promise.race([first, second]);
    const { id } = await store.create(repo, { kind: 'pr', prNumber: 7 });
    await store.settled();

    release();
    await Promise.all([first, second]);
    expect(await storedSession(id)).toMatchObject({ status: 'open', worktreeOk: true });
  });
});

describe('SessionStore.opened', () => {
  it('resolves once a new PR session is open at its head', async () => {
    const { id } = await store.create(repo, { kind: 'pr', prNumber: 7 });
    expect(await store.opened(id)).toMatchObject({
      id,
      status: 'open',
      headSha: fixture.headSha,
    });
  });

  it('resolves failed with the error for a PR GitHub does not know', async () => {
    const { id } = await store.create(repo, { kind: 'pr', prNumber: 99 });
    const failed = await store.opened(id);
    expect(failed).toMatchObject({ status: 'failed' });
    expect(failed?.error).toBeTruthy();
  });

  it('resolves closed for a session closed while its worktree was being made', async () => {
    const { atWorktree, release } = holdWorktreeAdd();
    const { id } = await store.create(repo, { kind: 'pr', prNumber: 7 });
    await atWorktree;
    const opening = store.opened(id);
    await store.close(id);
    release();
    expect(await opening).toMatchObject({ status: 'closed' });
  });

  it('a close not awaited wins over a worktree that finishes meanwhile: closed, no review, no worktree', async () => {
    const { atWorktree, release } = holdWorktreeAdd();
    let id = 0;
    let releaseCleanup = () => {};
    const cleanupHeld = new Promise<void>((r) => (releaseCleanup = r));
    const stillCreating = () =>
      db.prepare<[number], { status: string }>('SELECT status FROM sessions WHERE id = ?').get(id)
        ?.status === 'creating';
    const reviewed: number[] = [];
    const reviewingStore = new SessionStore({
      db,
      exec: async (cmd, args, opts) => {
        if (cmd === 'git' && args[0] === 'worktree' && args[1] !== 'add' && stillCreating()) {
          await cleanupHeld;
        }
        return storeExec(cmd, args, opts);
      },
      github,
      home,
      now: () => new Date('2026-11-28T12:00:00.000Z'),
      agents: {
        latest: () => [],
        running: () => false,
        cancelSession: () => {},
        reviewOnOpen: (session) => {
          reviewed.push(session.id);
          return Promise.resolve();
        },
      },
      reviewOnOpen: true,
    });
    const created = await reviewingStore.create(repo, { kind: 'pr', prNumber: 7 });
    id = created.id;
    await atWorktree;

    const closing = reviewingStore.close(id);
    release();
    const opened = await reviewingStore.opened(id);
    releaseCleanup();
    await closing;
    await reviewingStore.settled();

    expect(opened).toMatchObject({ status: 'closed' });
    expect(opened?.closedAt).toBeTruthy();
    expect(reviewed).toEqual([]);
    expect(existsSync(created.worktreePath)).toBe(false);
  });

  it('returns an open session without waiting for other sessions still opening', async () => {
    const s = await createPr();
    const { atWorktree, release } = holdWorktreeAdd();
    await store.create(repo, { kind: 'local', baseRef: 'origin/main' });
    await atWorktree;
    const opened = await store.opened(s.id);
    release();
    expect(opened).toMatchObject({ id: s.id, status: 'open' });
  });

  it('gives undefined for an unknown id', async () => {
    expect(await store.opened(4242)).toBeUndefined();
  });

  it('does not wait for the review on open', async () => {
    let finishReview = () => {};
    const reviewing = new Promise<void>((r) => (finishReview = r));
    const reviewed: number[] = [];
    const reviewingStore = new SessionStore({
      db,
      exec,
      github,
      home,
      now: () => new Date('2026-11-28T12:00:00.000Z'),
      agents: {
        latest: () => [],
        running: () => false,
        cancelSession: () => {},
        reviewOnOpen: (session) => {
          reviewed.push(session.id);
          return reviewing;
        },
      },
      reviewOnOpen: true,
    });
    const { id } = await reviewingStore.create(repo, { kind: 'pr', prNumber: 7 });
    expect(await reviewingStore.opened(id)).toMatchObject({ status: 'open' });
    finishReview();
    await reviewingStore.settled();
    expect(reviewed).toEqual([id]);
  });

  it('resolves every caller waiting on the same session', async () => {
    const { id } = await store.create(repo, { kind: 'pr', prNumber: 7 });
    const [a, b] = await Promise.all([store.opened(id), store.opened(id)]);
    expect(a).toMatchObject({ status: 'open' });
    expect(b).toMatchObject({ status: 'open' });
  });

  it('resolves undefined, not a rejection, when the database closes mid-open', async () => {
    const { atWorktree, release } = holdWorktreeAdd();
    const { id } = await store.create(repo, { kind: 'pr', prNumber: 7 });
    await atWorktree;
    const opening = store.opened(id);
    db.close();
    release();
    await expect(opening).resolves.toBeUndefined();
    await store.settled().catch(() => undefined);
  });
});

describe('SessionStore background work that fails', () => {
  let errors: MockInstance<typeof console.error>;
  let unhandled: unknown[];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    unhandled = [];
    process.on('unhandledRejection', onUnhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    errors.mockRestore();
  });

  const nextTurn = () => new Promise<void>((r) => setImmediate(r));

  it('logs an open that fails once the database has closed, and leaves no unhandled rejection', async () => {
    const { atWorktree, release } = holdWorktreeAdd();
    await store.create(repo, { kind: 'pr', prNumber: 7 });
    await atWorktree;
    db.close();
    release();
    await store.settled().catch(() => undefined);
    await nextTurn();

    expect(unhandled).toEqual([]);
    expect(errors.mock.calls).toEqual([[expect.stringMatching(/^Session work failed: /)]]);
  });

  it('logs nothing for an open that succeeds', async () => {
    await createPr();
    await nextTurn();

    expect(unhandled).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('logs a rebase whose work rejects, and leaves no unhandled rejection', async () => {
    const rejectingStore = new SessionStore({
      db,
      exec,
      github,
      home,
      now: () => new Date('2026-11-28T12:00:00.000Z'),
      agents: {
        latest: () => [],
        running: () => false,
        cancelSession: () => {},
        reviewOnOpen: () => Promise.reject(new Error('review failed')),
      },
      reviewOnOpen: false,
    });
    const { id } = await rejectingStore.create(repo, { kind: 'pr', prNumber: 7 });
    await rejectingStore.settled();
    await pushToPr();

    await rejectingStore.rebase(await storedSession(id), { review: true });
    await rejectingStore.settled().catch(() => undefined);
    await nextTurn();

    expect(unhandled).toEqual([]);
    expect(errors.mock.calls).toEqual([['Session work failed: review failed']]);
  });
});
