import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCliRunner } from '../agents/cliRunner';
import { toolRunner } from '../agents/commandRunner';
import {
  type AgentEvent,
  type AgentHandle,
  type AgentRunner,
  type AgentSpec,
  EventQueue,
  type Usage,
} from '../agents/runner';
import { spawnAgent } from '../agents/spawn';
import type { GhReviewThread } from '../github/github';
import { type Db, openDb } from '../infra/db';
import { exec } from '../infra/exec';
import { getSession } from '../sessions/sessionStore';
import { fakeClaude } from '../testing/fakeClaude';
import { fakeComment, fakeGitHub, fakePr, fakeThread } from '../testing/fakeGitHub';
import { collect, listAgents, makeFixtureRepo, makeTempHome, waitUntil } from '../testing/fixtures';
import { openReviewSession, type ReviewSession } from '../testing/reviewApi.contract.fixtures';
import { openTestSession } from '../testing/testApp';
import {
  ActiveRunError,
  type AgentRun,
  createReviewApi,
  type ReviewApi,
  type ReviewEvent,
  type Session,
  SessionNotOpen,
  UnknownProvider,
} from './api';
import { FOLLOW_UP } from './followUp';
import { AgentRuns } from './runs/agentRuns';

let tmp: string;
let home: string;
let root: string;
let removeTmp: () => void;
let openedApp: FastifyInstance | undefined;
let openedDb: Db | undefined;
let live: number;

beforeEach(() => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
  live = 0;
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

function holdingRunner(answers: Record<string, Answer>, provider?: string) {
  let holding = true;
  let starts = 0;
  const held: (() => void)[] = [];
  const cancels = new Map<AgentHandle, () => void>();
  const runner: AgentRunner = {
    provider,
    start<T>(spec: AgentSpec<T>): AgentHandle<T> {
      starts++;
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
  return { runner, release, started: () => held.length, starts: () => starts };
}

const ANSWERS: Record<string, Answer> = {
  security: { findings: [finding('Injection'), finding('Secret')] },
  performance: { findings: [finding('Slow loop')] },
  standards: { findings: [] },
};

async function openApi({
  answers = ANSWERS,
  provider,
  providers,
  threads = [],
}: {
  answers?: Record<string, Answer>;
  provider?: string;
  providers?: AgentRunner[];
  threads?: GhReviewThread[];
} = {}) {
  const fake = holdingRunner(answers, provider);
  const github = fakeGitHub({ prs: [fakePr({ number: 7 })] });
  github.threads.set(7, threads);
  github.viewerLogin = 'me';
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
    providers,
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

describe('the runner a review API starts agents with', () => {
  const options = () => {
    openedDb = openDb(home);
    return { db: openedDb, exec, github: fakeGitHub(), home, now: () => new Date() };
  };

  it('is refused when neither a runner nor env is given', () => {
    expect(() => createReviewApi(options())).toThrow(/env.*runner|runner.*env/);
  });

  it('is the runner given, even with env', () => {
    const runner: AgentRunner = {
      provider: 'given',
      start: () => ({ events: new EventQueue() }),
      cancel: () => undefined,
    };

    const api = createReviewApi({ ...options(), runner, env: {} });

    expect(api.runner.provider).toBe('given');
  });

  it('accepts the built-in Claude Code given as the runner', () => {
    const runner = createCliRunner({ spawn: fakeClaude({ events: [] }), userHome: home });

    const api = createReviewApi({ ...options(), runner });

    expect(api.runner.provider).toBe('claude-code');
  });
});

describe('a provider picked by name for a start', () => {
  const startsWith = {
    startReview: (api: ReviewApi, session: Session, provider: string) =>
      api.startReview(session, { provider }),
    rerunAll: (api: ReviewApi, session: Session, provider: string) =>
      api.rerunAll(session, { wholePr: false, regenerateBaseMap: false, provider }),
    startAgent: (api: ReviewApi, session: Session, provider: string) =>
      api.startAgent(session, 'security', { ...runOptions, provider }),
  };
  const starts = Object.entries(startsWith);

  async function withOther(threads: GhReviewThread[] = []) {
    const other = holdingRunner(ANSWERS, 'other');
    other.release();
    const opened = await openApi({ provider: 'default', providers: [other.runner], threads });
    opened.release();
    return { ...opened, other };
  }

  it.each(starts)('%s runs every agent on that provider', async (_, start) => {
    const { api, session, starts: defaultStarts } = await withOther();

    const handle = await start(api, session, 'other');

    expect(new Set(handle?.runs.map((r) => r.provider))).toEqual(new Set(['other']));
    expect(defaultStarts()).toBe(0);
  });

  it("rerunAll's follow-up runs on that provider", async () => {
    const pushedBack = fakeThread('PRRT_1', [
      fakeComment('101', 'me', 'Rename `x`.'),
      fakeComment('102', 'octocat', 'No, `x` is fine.', 1),
    ]);
    const { api, session, starts: defaultStarts } = await withOther([pushedBack]);

    await api.rerunAll(session, { wholePr: false, regenerateBaseMap: false, provider: 'other' });

    const followUp = await vi.waitFor(() => {
      const run = api.latest(session.id).find((r) => r.agentKey === FOLLOW_UP.key);
      if (!run) throw new Error('no follow-up run yet');
      return run;
    });
    expect(followUp.provider).toBe('other');
    expect(defaultStarts()).toBe(0);
  });

  it('runs on the default when no provider is named', async () => {
    const { api, session, other } = await withOther();

    const handle = await api.startAgent(session, 'security', runOptions);

    expect(handle?.runs.map((r) => r.provider)).toEqual(['default']);
    expect(other.starts()).toBe(0);
  });

  it("runs on the default when the default's own name is given", async () => {
    const { api, session, other } = await withOther();

    const handle = await api.startAgent(session, 'security', {
      ...runOptions,
      provider: 'default',
    });

    expect(handle?.runs.map((r) => r.provider)).toEqual(['default']);
    expect(other.starts()).toBe(0);
  });

  it.each(starts)('%s refuses an unknown name, leaving no run or listener', async (_, start) => {
    const { api, db, session } = await withOther();
    const runsBefore = agentRunCount(db);
    const listenersBefore = live;

    const refusal: unknown = await start(api, session, 'nobody').catch((e: unknown) => e);

    expect(refusal).toBeInstanceOf(UnknownProvider);
    expect(refusal).toHaveProperty('message', 'No provider named "nobody"');

    expect(agentRunCount(db)).toBe(runsBefore);
    expect(api.latest(session.id)).toEqual([]);
    expect(live).toBe(listenersBefore);
  });
});

describe('the providers a review API is given', () => {
  const named = (provider?: string): AgentRunner => ({
    provider,
    start: () => ({ events: new EventQueue() }),
    cancel: () => undefined,
  });
  const create = (runner: AgentRunner, providers: AgentRunner[]) => {
    openedDb = openDb(home);
    return createReviewApi({
      db: openedDb,
      exec,
      github: fakeGitHub(),
      home,
      runner,
      providers,
      now: () => new Date(),
    });
  };

  it.each([
    ['one without a name', named('default'), [named()], /name/],
    ['two with the same name', named('default'), [named('other'), named('other')], /other/],
    ["one with the default's name", named('default'), [named('default')], /default/],
    [
      'a runner that is not the built-in Claude Code named claude-code',
      named('claude-code'),
      [],
      /claude-code/,
    ],
    [
      'one that is not the built-in Claude Code named claude-code',
      named('default'),
      [named('claude-code')],
      /claude-code/,
    ],
  ])('are refused with %s', (_, runner, providers, problem) => {
    expect(() => create(runner, providers)).toThrow(problem);
  });
});

describe('a review through a command-line tool', () => {
  const tool = fileURLToPath(new URL('../../test/fixtures/tools/fakeTool.mjs', import.meta.url));

  it("gives the tool's finding as a comment that names the tool, with no model or token count", async () => {
    const commandRunner = toolRunner(tool, [], {
      spawn: spawnAgent,
      env: { PATH: dirname(process.execPath), FAKE_TOOL_MODE: 'json' },
    });
    const { api, session } = await openApi({ provider: 'default', providers: [commandRunner] });

    const handle = await api.startAgent(session, 'security', {
      ...runOptions,
      provider: 'fakeTool.mjs',
    });
    if (!handle) throw new Error('security not started');
    const events = await collect(handle.events);

    const found = events.flatMap((e) => (e.type === 'comment' ? [e.comment] : []));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'feature.ts', line: 1 });
    expect(found[0]?.source).toMatchObject({
      provider: 'fakeTool.mjs',
      model: null,
      runTokens: 'unknown',
    });
    expect(endings(events).map((r) => r.status)).toEqual(['done']);
    expect(events.at(-1)?.type).toBe('agent-ended');
  });
});

describe('the env given to a review API', () => {
  const tool = fileURLToPath(new URL('../../test/fixtures/tools/fakeTool.mjs', import.meta.url));
  let bin: string;
  let opened: ReviewSession | undefined;

  beforeEach(() => {
    bin = join(tmp, 'bin');
    mkdirSync(bin);
    symlinkSync(tool, join(bin, 'claude'));
    // eslint-disable-next-line n/no-process-env -- keeps git on PATH while a stale claude lookup finds the fake
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
    vi.stubEnv('REVIEW_FOX_ONLY_IN_PROCESS', '1');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await opened?.close();
    opened = undefined;
  });

  it('reaches Claude Code, and the test process env does not', async () => {
    opened = await openReviewSession();
    const file = join(tmp, 'env.json');
    const api = createReviewApi({
      ...opened.options,
      env: {
        PATH: `${bin}:${dirname(process.execPath)}`,
        FAKE_TOOL_ENV_FILE: file,
        FAKE_TOOL_MODE: 'fail',
        REVIEW_FOX_TEST_MARK: 'given',
      },
    });

    const handle = await api.startAgent(opened.session, 'security', runOptions);
    if (!handle) throw new Error('security not started');
    await collect(handle.events);

    const seen: unknown = JSON.parse(readFileSync(file, 'utf8'));
    expect(seen).toEqual({ mark: 'given', onlyInProcess: false });
  });
});
