import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join, relative } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type AgentEvent,
  type AgentHandle,
  type AgentRunner,
  type AgentSpec,
  EventQueue,
  type Usage,
} from '../agents/runner';
import { ensureRepo } from '../github/github';
import { type Db, openDb } from '../infra/db';
import { type Exec, exec } from '../infra/exec';
import { getSession, SessionStore } from '../sessions/sessionStore';
import { fakeGitHub, fakePr } from '../testing/fakeGitHub';
import {
  collect,
  createSessionAndWait,
  listAgents,
  makeFixtureRepo,
  makeTempHome,
  runGit,
  waitUntil,
} from '../testing/fixtures';
import { openTestSession } from '../testing/testApp';
import {
  ActiveRunError,
  type AgentRun,
  createReviewApi,
  createReviewServer,
  NotARepo,
  type ReviewEvent,
  SessionNotOpen,
} from './api';
import { AgentRuns } from './runs/agentRuns';

let tmp: string;
let home: string;
let root: string;
let removeTmp: () => void;
let openedApp: FastifyInstance | undefined;
let openedDb: Db | undefined;
let live: number;
let dbs: Db[];

beforeEach(() => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
  live = 0;
  dbs = [];
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with apply on the instance
  const subscribe = AgentRuns.prototype.subscribe;
  vi.spyOn(AgentRuns.prototype, 'subscribe').mockImplementation(function (
    this: AgentRuns,
    ...args: Parameters<AgentRuns['subscribe']>
  ) {
    const off = subscribe.apply(this, args);
    live++;
    let removed = false;
    return () => {
      if (!removed) live--;
      removed = true;
      off();
    };
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await openedApp?.close();
  openedApp = undefined;
  openedDb?.close();
  openedDb = undefined;
  for (const db of dbs) db.close();
  removeTmp();
});

const USAGE: Usage = {
  inputTokens: 10,
  freshInputTokens: 10,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 5,
  numTurns: 1,
  costUsd: null,
};

const finding = (title: string) => ({
  severity: 'major',
  file: 'feature.ts',
  line: 1,
  title,
  body: `${title}: details.`,
});

type Answer = { findings: ReturnType<typeof finding>[] } | { error: string };

function holdingRunner(answers: Record<string, Answer>) {
  let holding = true;
  const held: (() => void)[] = [];
  const cancels = new Map<AgentHandle, () => void>();
  const runner: AgentRunner = {
    start<T>(spec: AgentSpec<T>): AgentHandle<T> {
      const queue = new EventQueue<AgentEvent<T>>();
      queue.push({ type: 'status', status: 'working' });
      const fail = (error: string) => {
        queue.push({ type: 'status', status: 'error', error });
        queue.end();
      };
      const finish = () => {
        const answer = answers[spec.key] ?? { error: `No answer for ${spec.key}` };
        if ('error' in answer) {
          fail(answer.error);
          return;
        }
        const read = spec.readOutput({ summary: 'S.', findings: answer.findings, rulesUsed: [] });
        if ('problem' in read) {
          fail(read.problem);
          return;
        }
        queue.push({ type: 'result', output: read.output, usage: USAGE, model: 'sonnet' });
        queue.push({ type: 'status', status: 'done' });
        queue.end();
      };
      const handle = { events: queue };
      cancels.set(handle, () => fail('Cancelled'));
      if (holding) held.push(finish);
      else finish();
      return handle;
    },
    cancel: (handle) => cancels.get(handle)?.(),
  };
  const release = () => {
    holding = false;
    for (const finish of held.splice(0)) finish();
  };
  return { runner, release, started: () => held.length };
}

const ANSWERS: Record<string, Answer> = {
  security: { findings: [finding('Injection'), finding('Secret')] },
  performance: { findings: [finding('Slow loop')] },
  standards: { findings: [] },
};

async function openApi({ answers = ANSWERS }: { answers?: Record<string, Answer> } = {}) {
  const fake = holdingRunner(answers);
  const github = fakeGitHub({ prs: [fakePr({ number: 7 })] });
  const fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 7);
  const { app, session: opened } = await openTestSession(
    { home, roots: [root], github, runner: fake.runner },
    fixture.path,
  );
  openedApp = app;
  const db = openDb(home);
  openedDb = db;
  const session = await getSession(db, opened.id);
  if (!session) throw new Error(`no session ${opened.id}`);
  const api = createReviewApi({
    db,
    exec,
    github,
    home,
    runner: fake.runner,
    now: () => new Date(),
  });
  return { api, app, db, session, ...fake };
}

const comments = (events: ReviewEvent[], runId: number) =>
  events.filter((e) => e.type === 'comment' && e.comment.runId === runId);
const endings = (events: ReviewEvent[]) =>
  events.flatMap((e) => (e.type === 'agent-ended' ? [e.run] : []));
const endingOf = (events: ReviewEvent[], runId: number) =>
  events.findIndex((e) => e.type === 'agent-ended' && e.run.id === runId);
const tick = () => new Promise((r) => setTimeout(r, 20));

function reading(events: AsyncIterable<ReviewEvent>) {
  const state = { ended: false };
  const all = collect(events).then((es) => {
    state.ended = true;
    return es;
  });
  return { state, all };
}

const agentRunCount = (db: Db) =>
  db.prepare<[], { n: number }>('SELECT count(*) AS n FROM agent_runs').get()?.n;

const runOptions = { extraInstructions: null, regenerateBaseMap: false };

describe('a started review returns a handle', () => {
  it("yields each run's comments before its ending, one ending per started run, then ends", async () => {
    const { api, session, release } = await openApi();
    const handle = await api.startReview(session);
    const read = reading(handle.events);
    release();
    const events = await read.all;

    expect(
      endings(events)
        .map((r) => r.id)
        .toSorted((a, b) => a - b),
    ).toEqual(handle.runs.map((r) => r.id).toSorted((a, b) => a - b));
    const byKey = (key: string) => handle.runs.find((r) => r.agentKey === key);
    const security = byKey('security');
    const performance = byKey('performance');
    if (!security || !performance) throw new Error('reviewers not started');
    expect(comments(events, security.id)).toHaveLength(2);
    expect(comments(events, performance.id)).toHaveLength(1);
    const afterTheirEnding = events.filter(
      (e, i) => e.type === 'comment' && i > endingOf(events, e.comment.runId),
    );
    expect(afterTheirEnding).toEqual([]);
  });

  it('ends a run that fails with its ending, status error', async () => {
    const { api, session, release } = await openApi({ answers: { security: { error: 'Boom' } } });
    const handle = await api.startAgent(session, 'security', runOptions);
    if (!handle) throw new Error('security not started');
    release();
    const events = await collect(handle.events);

    expect(events).toMatchObject([
      { type: 'agent-ended', run: { status: 'error', error: 'Boom' } },
    ]);
  });

  it('ends Domain without domain rules with its ending and no comment', async () => {
    const { api, session } = await openApi();
    const handle = await api.startAgent(session, 'domain', runOptions);
    if (!handle) throw new Error('domain not started');
    const events = await collect(handle.events);

    expect(events).toMatchObject([
      { type: 'agent-ended', run: { agentKey: 'domain', status: 'done' } },
    ]);
  });

  it('leaves out an agent that is already running', async () => {
    const { api, session, release } = await openApi();
    await api.startAgent(session, 'security', runOptions);
    const handle = await api.startReview(session);
    release();
    const events = await collect(handle.events);

    expect(handle.runs.map((r) => r.agentKey)).not.toContain('security');
    expect(handle.runs.length).toBeGreaterThan(0);
    expect(endings(events).map((r) => r.agentKey)).not.toContain('security');
  });

  it('starts nothing and ends at once when every agent is already running', async () => {
    const { api, session } = await openApi();
    await api.startReview(session);
    const handle = await api.startReview(session);

    expect(handle.runs).toEqual([]);
    expect(await collect(handle.events)).toEqual([]);
  });

  it('ends when the session is cancelled mid-run', async () => {
    const { api, session, started } = await openApi();
    const handle = await api.startAgent(session, 'security', runOptions);
    if (!handle) throw new Error('security not started');
    await waitUntil(() => started() === 1);
    const read = reading(handle.events);
    await tick();
    expect(read.state.ended).toBe(false);

    api.cancelSession(session.id);
    const events = await read.all;

    expect(endings(events)).toMatchObject([{ status: 'error' }]);
  });

  it('ends when the API is stopped mid-run', async () => {
    const { api, session, started } = await openApi();
    const handle = await api.startAgent(session, 'security', runOptions);
    if (!handle) throw new Error('security not started');
    await waitUntil(() => started() === 1);
    const read = reading(handle.events);
    await tick();
    expect(read.state.ended).toBe(false);

    api.stopAll();
    await read.all;

    expect(read.state.ended).toBe(true);
  });

  it('refuses to re-run while an agent is running, starting nothing and leaving no listener', async () => {
    const { api, db, session } = await openApi();
    await api.startAgent(session, 'standards', runOptions);
    const runsBefore = agentRunCount(db);
    const listenersBefore = live;

    await expect(
      api.rerunAll(session, { wholePr: false, regenerateBaseMap: false }),
    ).rejects.toThrow(ActiveRunError);

    expect(agentRunCount(db)).toBe(runsBefore);
    expect(live).toBe(listenersBefore);
  });
});

describe('a session that is not open', () => {
  it('refuses a session closed after it was read, leaving no run or listener', async () => {
    const { api, db, session } = await openApi();
    db.prepare("UPDATE sessions SET status = 'closed' WHERE id = ?").run(session.id);
    const runsBefore = agentRunCount(db);
    const listenersBefore = live;

    await expect(api.startReview(session)).rejects.toThrow(SessionNotOpen);

    expect(agentRunCount(db)).toBe(runsBefore);
    expect(live).toBe(listenersBefore);
  });
});

const isEnded = (run: AgentRun | undefined) => run?.status === 'done' || run?.status === 'error';

describe('POST /review through the app', () => {
  it('leaves the session with no listener once its runs end', async () => {
    const { app, session, release } = await openApi();
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/review` });
    expect(res.statusCode).toBe(200);
    expect(live).toBe(1);

    release();
    await waitUntil(async () => (await listAgents(app, session.id)).every(isEnded));

    expect(live).toBe(0);
  });
});

describe('a listener that throws', () => {
  it('on every event does not cut the stream short', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api, session, release } = await openApi();
    api.subscribe(session.id, () => {
      throw new Error('Listener broke');
    });

    const handle = await api.startAgent(session, 'security', runOptions);
    if (!handle) throw new Error('security not started');
    release();
    const events = await collect(handle.events);

    expect(events).toMatchObject([
      { type: 'comment' },
      { type: 'comment' },
      { type: 'agent-ended', run: { status: 'done', error: null } },
    ]);
  });
});

function gatedExec(holds: (args: string[], cwd: string | undefined) => boolean) {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const gated: Exec = async (cmd, args, opts) => {
    if (cmd === 'git' && holds(args, opts?.cwd)) await gate;
    return exec(cmd, args, opts);
  };
  return { exec: gated, release };
}

const addingWorktree = (pr: number) => (args: string[]) =>
  args[0] === 'worktree' && args[1] === 'add' && (args[3] ?? '').endsWith(`-${pr}`);

async function sessionsSetup() {
  const github = fakeGitHub({ prs: [fakePr({ number: 7 }), fakePr({ number: 8 })] });
  const fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 7);
  await runGit(join(tmp, 'seed'), 'push', join(tmp, 'origin.git'), 'feature:refs/pull/8/head');
  const api = (apiExec: Exec = exec) => {
    const db = openDb(home);
    dbs.push(db);
    const reviews = createReviewApi({
      db,
      exec: apiExec,
      github,
      home,
      runner: holdingRunner(ANSWERS).runner,
      now: () => new Date(),
    });
    return { api: reviews, db };
  };
  return { github, repoPath: fixture.path, api };
}

const makingWorktree = async (db: Db, id: number) =>
  (await getSession(db, id))?.steps.at(-1)?.status === 'active';

const repoCount = (db: Db) =>
  db.prepare<[], { n: number }>('SELECT count(*) AS n FROM repos').get()?.n;

describe('opening a session through the API', () => {
  it('names one repo by its git top level, whatever path points into it', async () => {
    const { repoPath, api: make } = await sessionsSetup();
    const { api, db } = make();
    mkdirSync(join(repoPath, 'sub'));

    const ids = [];
    for (const repo of [relative(process.cwd(), repoPath), `${repoPath}/`, join(repoPath, 'sub')]) {
      const { done } = await api.openSession({ repo, pr: 7 });
      ids.push((await done).id);
    }

    expect(new Set(ids).size).toBe(1);
    expect(repoCount(db)).toBe(1);
  });

  it('finds the open session of a repo known by a symlinked path, adding no repo row', async () => {
    const { github } = await sessionsSetup();
    const linked = join(tmp, 'linked');
    symlinkSync(root, linked);
    const linkedRepo = join(linked, 'widgets');
    const db = openDb(home);
    dbs.push(db);
    const { reviews, sessions } = createReviewServer({
      db,
      exec,
      github,
      home,
      runner: holdingRunner(ANSWERS).runner,
      now: () => new Date(),
      reviewOnOpen: false,
    });
    const existing = await sessions.create(ensureRepo(db, linkedRepo), { kind: 'pr', prNumber: 7 });
    expect(await sessions.opened(existing.id)).toMatchObject({ status: 'open' });

    const { done } = await reviews.openSession({ repo: linkedRepo, pr: 7 });

    expect(await done).toMatchObject({ id: existing.id, repo: linkedRepo });
    expect(repoCount(db)).toBe(1);
  });

  it('opens a PR through the app on the repo row opened by a symlinked path', async () => {
    const github = fakeGitHub({ prs: [fakePr({ number: 7 })] });
    await makeFixtureRepo(tmp, join(root, 'widgets'), 7);
    const linked = join(tmp, 'linked');
    symlinkSync(root, linked);
    const linkedRepo = join(linked, 'widgets');
    const { app, session } = await openTestSession({ home, roots: [linked], github }, linkedRepo);
    openedApp = app;
    const db = openDb(home);
    dbs.push(db);

    const again = await createSessionAndWait(app, linkedRepo, 7);

    expect(session).toMatchObject({ status: 'open', repo: linkedRepo });
    expect(again.id).toBe(session.id);
    expect(repoCount(db)).toBe(1);
  });

  it('refuses a path that does not exist or is not a git repo, adding no repo row', async () => {
    const { api: make } = await sessionsSetup();
    const { api, db } = make();
    const plain = join(tmp, 'plain');
    mkdirSync(plain);

    await expect(api.openSession({ repo: join(tmp, 'nope'), pr: 7 })).rejects.toThrow(NotARepo);
    await expect(api.openSession({ repo: plain, pr: 7 })).rejects.toThrow(NotARepo);

    expect(repoCount(db)).toBe(0);
  });

  it('fails a stale creating session left by an earlier process and opens a new one', async () => {
    const { repoPath, api: make } = await sessionsSetup();
    const { api, db } = make();
    const repo = ensureRepo(db, realpathSync(repoPath));
    const stale = Number(
      db
        .prepare(
          `INSERT INTO sessions (repo_id, kind, pr_number, base_ref, title, base_sha, head_sha, worktree_path, status, created_at, steps)
           VALUES (?, 'pr', 7, NULL, '', '', '', ?, 'creating', ?, '[]')`,
        )
        .run(repo.id, join(home, 'worktrees', 'widgets-7'), new Date().toISOString())
        .lastInsertRowid,
    );

    const { done } = await api.openSession({ repo: repoPath, pr: 7 });
    const opened = await done;

    expect(opened).toMatchObject({ status: 'open' });
    expect(opened.id).not.toBe(stale);
    expect(await getSession(db, stale)).toMatchObject({ status: 'failed' });
  });

  it('opens a second PR while the first is still making its worktree', async () => {
    const { repoPath, api: make } = await sessionsSetup();
    const gate = gatedExec(addingWorktree(7));
    const { api, db } = make(gate.exec);
    const first = await api.openSession({ repo: repoPath, pr: 7 });
    await waitUntil(() => makingWorktree(db, first.session.id));

    const second = await api.openSession({ repo: repoPath, pr: 8 });

    expect(await second.done).toMatchObject({ status: 'open', prNumber: 8 });
    gate.release();
    expect(await first.done).toMatchObject({ status: 'open', prNumber: 7 });
  });

  it('starts no review when it opens a session', async () => {
    const stores: SessionStore[] = [];
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with apply on the instance
    const create = SessionStore.prototype.create;
    vi.spyOn(SessionStore.prototype, 'create').mockImplementation(function (
      this: SessionStore,
      ...args: Parameters<SessionStore['create']>
    ) {
      stores.push(this);
      return create.apply(this, args);
    });
    const { repoPath, api: make } = await sessionsSetup();
    const { api } = make();

    const opened = await (await api.openSession({ repo: repoPath, pr: 7 })).done;
    await Promise.all(stores.map((store) => store.settled()));

    expect(stores).not.toEqual([]);
    expect(api.latest(opened.id)).toEqual([]);
  });

  it('reopens an open session at its stored head after the PR moved on', async () => {
    const { github, repoPath, api: make } = await sessionsSetup();
    const { api } = make();
    const first = await (await api.openSession({ repo: repoPath, pr: 7 })).done;
    const pr = github.prs.get(7);
    if (!pr) throw new Error('no PR 7');
    github.prs.set(7, { ...pr, headSha: 'f'.repeat(40) });

    const again = await (await api.openSession({ repo: repoPath, pr: 7 })).done;

    expect(again).toMatchObject({ id: first.id, headSha: first.headSha });
  });

  it('fails a session another API on the same home is still opening', async () => {
    const { repoPath, api: make } = await sessionsSetup();
    const gate = gatedExec(addingWorktree(7));
    const one = make(gate.exec);
    const other = make();
    const held = await one.api.openSession({ repo: repoPath, pr: 7 });
    await waitUntil(() => makingWorktree(one.db, held.session.id));

    await (
      await other.api.openSession({ repo: repoPath, pr: 8 })
    ).done;

    expect(await getSession(one.db, held.session.id)).toMatchObject({ status: 'failed' });
    gate.release();
    await held.done;
  });
});

describe('closing a session through the API', () => {
  async function openedSession(apiExec: Exec = exec) {
    const { repoPath, api: make } = await sessionsSetup();
    const { api, db } = make(apiExec);
    const opening = await api.openSession({ repo: repoPath, pr: 7 });
    return { api, db, opening, session: await opening.done };
  }

  it('sends its subscribers one closed event and gives the session closed', async () => {
    const { api, session } = await openedSession();
    const events: string[] = [];
    api.subscribe(session.id, (e) => {
      events.push(e.event);
    });

    const closed = await api.closeSession(session.id);

    expect(closed).toMatchObject({ id: session.id, status: 'closed' });
    expect(events).toEqual(['closed']);
  });

  it('cancels a run that is still running', async () => {
    const { api, session } = await openedSession();
    const handle = await api.startAgent(session, 'security', runOptions);
    const run = handle?.runs[0];
    if (!run) throw new Error('security not started');

    await api.closeSession(session.id);

    expect(api.get(run.id)).toMatchObject({
      status: 'error',
      error: 'Cancelled: the session was closed',
    });
  });

  it('gives undefined and sends no event for an unknown id', async () => {
    const { api } = await openedSession();
    const events: string[] = [];
    api.subscribe(999_999, (e) => {
      events.push(e.event);
    });

    expect(await api.closeSession(999_999)).toBeUndefined();
    expect(events).toEqual([]);
  });

  it('gives the session closed when it is closed twice', async () => {
    const { api, session } = await openedSession();

    expect(await api.closeSession(session.id)).toMatchObject({ status: 'closed' });
    expect(await api.closeSession(session.id)).toMatchObject({ status: 'closed' });
  });

  it('closes a session still making its worktree before the worktree is made, and its done gives closed', async () => {
    const { repoPath, api: make } = await sessionsSetup();
    const gate = gatedExec(addingWorktree(7));
    const { api, db } = make(gate.exec);
    const opening = await api.openSession({ repo: repoPath, pr: 7 });
    await waitUntil(() => makingWorktree(db, opening.session.id));

    const closed = await api.closeSession(opening.session.id);
    gate.release();

    expect(closed).toMatchObject({ status: 'closed' });
    expect(await opening.done).toMatchObject({ status: 'closed' });
  });

  it('closes a session still making its worktree, and its done gives closed', async () => {
    const { repoPath, api: make } = await sessionsSetup();
    const gate = gatedExec(addingWorktree(7));
    const { api, db } = make(gate.exec);
    const opening = await api.openSession({ repo: repoPath, pr: 7 });
    await waitUntil(() => makingWorktree(db, opening.session.id));

    const closing = api.closeSession(opening.session.id);
    gate.release();

    expect(await closing).toMatchObject({ status: 'closed' });
    expect(await opening.done).toMatchObject({ status: 'closed' });
  });
});
