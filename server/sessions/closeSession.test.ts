import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createCliRunner } from '../agents/cliRunner';
import { addDraft as insertDraft } from '../drafts/drafts';
import type { ReviewPreview } from '../drafts/posting';
import { openDb } from '../infra/db';
import { type Exec, exec as realExec } from '../infra/exec';
import { AgentRuns } from '../review/runs/agentRuns';
import { fakeClaude, loadTranscript } from '../testing/fakeClaude';
import { type FakeGitHub, fakeGitHub, fakePr } from '../testing/fakeGitHub';
import {
  createSessionAndWait,
  type FixtureRepo,
  listAgents,
  makeFixtureRepo,
  makeTempHome,
  runGit,
  waitUntil,
} from '../testing/fixtures';
import { noRunner, testApp } from '../testing/testApp';
import type { Session } from './session';

// #39 Closing a session from the home screen: running agents are cancelled, the worktree is
// removed, and the confirm can warn about accepted drafts not yet posted/exported.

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

// Every agent writes its first events, then keeps running until killed.
const working = loadTranscript('security-sample').slice(0, 2);

async function setup({ exec, github = fakeGitHub() }: { exec?: Exec; github?: FakeGitHub } = {}) {
  const spawn = fakeClaude({ events: working, hang: true });
  const app = testApp({
    home,
    roots: [root],
    ...(exec !== undefined && { exec }),
    github,
    runner: createCliRunner({ spawn, userHome: '/home/user' }),
  });
  await app.inject({ method: 'POST', url: '/api/repos/open', payload: { path: fixture.path } });
  return { app, spawn };
}

type App = Awaited<ReturnType<typeof setup>>['app'];

async function startReview(app: App, id: number) {
  await app.inject({ method: 'POST', url: `/api/sessions/${id}/review` });
  await waitUntil(async () => (await listAgents(app, id)).every((r) => r.status !== 'queued'));
}

describe('POST /api/sessions/:id/close', () => {
  it('cancels the running agents of that session, then removes the worktree', async () => {
    const { app, spawn } = await setup();
    const session = await createSessionAndWait(app, fixture.path, 7);
    await startReview(app, session.id);

    const res = await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/close` });

    expect(res.json()).toMatchObject({ status: 'closed' });
    expect(existsSync(session.worktreePath)).toBe(false);
    // Domain has no rules in this repo, so it finished at once; the other four were working.
    const runs = await listAgents(app, session.id);
    const cancelled = runs.filter((r) => r.status === 'error');
    expect(cancelled.map((r) => r.agentKey)).toEqual([
      'security',
      'performance',
      'standards',
      'cartographer',
    ]);
    for (const run of cancelled) expect(run.error).toBe('Cancelled: the session was closed');
    // A cancelled run keeps the split and turns recorded before it stopped (#88): one API message.
    expect(cancelled.find((r) => r.agentKey === 'security')).toMatchObject({
      freshInputTokens: 2,
      cacheReadTokens: 5301,
      cacheCreationTokens: 5671,
      numTurns: 1,
    });
    expect(spawn.killed).toHaveLength(4);
    await app.close();
  });

  it("leaves another session's agents running", async () => {
    await runGit(fixture.path, 'fetch', 'origin', 'refs/pull/7/head');
    await runGit(fixture.path, 'push', 'origin', 'FETCH_HEAD:refs/pull/8/head');
    const { app, spawn } = await setup({
      github: fakeGitHub({ prs: [fakePr(), fakePr({ number: 8 })] }),
    });
    const closing = await createSessionAndWait(app, fixture.path, 7);
    const other = await createSessionAndWait(app, fixture.path, 8);
    await startReview(app, closing.id);
    // One agent only: five can run at once, and the closing session has four.
    await app.inject({ method: 'POST', url: `/api/sessions/${other.id}/agents/security/run` });
    await waitUntil(async () => (await listAgents(app, other.id))[0]?.status === 'working');

    await app.inject({ method: 'POST', url: `/api/sessions/${closing.id}/close` });

    expect(spawn.killed).toHaveLength(4);
    expect((await listAgents(app, other.id)).map((r) => r.status)).toEqual(['working']);
    await app.close();
  });

  it('gives the session a fresh signal after a close, which a server stop still aborts', () => {
    const db = openDb(home);
    const runs = new AgentRuns({
      db,
      exec: realExec,
      github: fakeGitHub(),
      home,
      runner: noRunner,
      now: () => new Date(),
      names: (key) => key,
      planFor: () => Promise.reject(new Error('no plan')),
      mapOnRequest: false,
    });
    const before = runs.sessionSignal(1);
    runs.cancelSession(1);
    const after = runs.sessionSignal(1);
    expect([before.aborted, after.aborted]).toEqual([true, false]);

    runs.stopAll();
    expect(after.aborted).toBe(true);
    db.close();
  });
});

describe('GET /api/sessions/:id/close-check', () => {
  const check = async (app: App, id: number) =>
    (await app.inject({ method: 'GET', url: `/api/sessions/${id}/close-check` })).json<unknown>();
  const addDraft = (app: App, id: number, line: number) =>
    app.inject({
      method: 'POST',
      url: `/api/sessions/${id}/drafts`,
      payload: { file: 'feature.ts', line, body: 'Hm' },
    });

  it('reports nothing to lose for a fresh session', async () => {
    const { app } = await setup();
    const session = await createSessionAndWait(app, fixture.path, 7);

    expect(await check(app, session.id)).toEqual({ unsentDrafts: 0, runningAgents: [] });
    await app.close();
  });

  it('counts accepted drafts while no review has been posted, and names the running agents', async () => {
    const { app } = await setup();
    const session = await createSessionAndWait(app, fixture.path, 7);
    await addDraft(app, session.id, 1); // your own comments are accepted drafts
    await addDraft(app, session.id, 1);
    await startReview(app, session.id);

    expect(await check(app, session.id)).toEqual({
      unsentDrafts: 2,
      runningAgents: ['Security', 'Performance', 'Code Quality / Standards', 'Cartographer'],
    });
    await app.close();
  });

  // Posts the session's review as previewed (#20: its drafts become posted).
  const postPreview = async (app: App, id: number) => {
    const preview = (
      await app.inject({ method: 'GET', url: `/api/sessions/${id}/post-preview` })
    ).json<ReviewPreview>();
    return app.inject({
      method: 'POST',
      url: `/api/sessions/${id}/posted-reviews`,
      payload: {
        event: 'COMMENT',
        body: 'Thanks',
        comments: preview.comments,
        summaryDraftIds: preview.summaryDraftIds,
        another: true,
      },
    });
  };

  it('reports no unsent drafts once their review was posted', async () => {
    const { app } = await setup();
    const session = await createSessionAndWait(app, fixture.path, 7);
    await addDraft(app, session.id, 1);
    expect((await postPreview(app, session.id)).statusCode).toBe(200);

    expect(await check(app, session.id)).toEqual({ unsentDrafts: 0, runningAgents: [] });
    await app.close();
  });

  it('counts a draft accepted after a post, but not the posted ones', async () => {
    const { app } = await setup();
    const session = await createSessionAndWait(app, fixture.path, 7);
    await addDraft(app, session.id, 1);
    await postPreview(app, session.id); // that draft is posted now
    await addDraft(app, session.id, 1);

    expect(await check(app, session.id)).toEqual({ unsentDrafts: 1, runningAgents: [] });
    await app.close();
  });

  it('still counts drafts accepted after a post, stale ones included', async () => {
    const { app } = await setup();
    const session = await createSessionAndWait(app, fixture.path, 7);
    await postPreview(app, session.id); // an earlier review, with nothing in it
    await addDraft(app, session.id, 1);
    const db = openDb(home);
    insertDraft(db, {
      sessionId: session.id,
      origin: 'user',
      agentRunId: null,
      state: 'accepted',
      file: 'feature.ts',
      line: 1,
      endLine: 1,
      body: 'On an older head',
      suggestedFix: null,
      anchoredSha: 'an-older-head', // stale
      onDiff: true,
    });
    db.close();

    expect(await check(app, session.id)).toEqual({ unsentDrafts: 2, runningAgents: [] });
    await app.close();
  });

  it('404s for an unknown session', async () => {
    const { app } = await setup();
    expect(
      (await app.inject({ method: 'GET', url: '/api/sessions/42/close-check' })).statusCode,
    ).toBe(404);
    await app.close();
  });
});

describe('closing a session that is not open', () => {
  it('closes a session still creating: the build stops and leaves no worktree behind', async () => {
    // Hold "Creating worktree" until the session has been closed.
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const exec: Exec = async (cmd, args, opts) => {
      if (cmd === 'git' && args[0] === 'worktree' && args[1] === 'add') await gate;
      return realExec(cmd, args, opts);
    };
    const { app } = await setup({ exec });
    const { id } = (
      await app.inject({
        method: 'POST',
        url: '/api/sessions',
        payload: { repo: fixture.path, pr: 7 },
      })
    ).json<Session>();
    await waitUntil(
      async () =>
        (await app.inject({ method: 'GET', url: `/api/sessions/${id}` })).json<Session>().steps[4]
          ?.status === 'active',
    );

    const res = await app.inject({ method: 'POST', url: `/api/sessions/${id}/close` });
    release();
    await app.close(); // waits for the background build

    expect(res.json()).toMatchObject({ status: 'closed' });
    const reopened = await setup();
    expect(
      (await reopened.app.inject({ method: 'GET', url: `/api/sessions/${id}` })).json(),
    ).toMatchObject({ status: 'closed' });
    const worktree = join(home, 'worktrees', 'widgets-7');
    expect(existsSync(worktree)).toBe(false);
    expect(await runGit(fixture.path, 'worktree', 'list', '--porcelain')).not.toContain(worktree);
    await reopened.app.close();
  });

  it('closes a failed session', async () => {
    const github = fakeGitHub();
    github.fail.pr = new Error('no such PR');
    const { app } = await setup({ github });
    const failed = await createSessionAndWait(app, fixture.path, 7);
    expect(failed.status).toBe('failed');

    const res = await app.inject({ method: 'POST', url: `/api/sessions/${failed.id}/close` });

    expect(res.json()).toMatchObject({ status: 'closed' });
    await app.close();
  });
});
