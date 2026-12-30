import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentRunner } from '../agents/runner';
import type { DraftView } from '../drafts/drafts';
import { type Exec, exec as realExec } from '../infra/exec';
import type { AgentRun } from '../review/runs/storedRuns';
import type { RemoteHead } from '../routes/sessions';
import { type FakeGitHub, fakeGitHub, fakePr } from '../testing/fakeGitHub';
import {
  type FixtureRepo,
  listAgents,
  makeFixtureRepo,
  makeTempHome,
  runGit,
  settleSession,
  waitUntil,
} from '../testing/fixtures';
import { noRunner, testApp } from '../testing/testApp';
import type { RebaseState, Session } from './session';

let tmp: string;
let home: string;
let root: string;
let removeTmp: () => void;
let fixture: FixtureRepo;

beforeEach(async () => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
  fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 7);
});

afterEach(() => {
  removeTmp();
});

const BUILT_IN = ['cartographer', 'domain', 'performance', 'security', 'standards'];
const byCodeUnit = (a: string, b: string) => Number(a > b) - Number(a < b);
const keys = (runs: AgentRun[]) => runs.map((r) => r.agentKey).toSorted(byCodeUnit);
const ended = (runs: AgentRun[]) => runs.every((r) => r.status === 'done' || r.status === 'error');

function countingRunner(): AgentRunner & { starts: number } {
  const runner: AgentRunner & { starts: number } = {
    starts: 0,
    start(spec, input) {
      runner.starts++;
      return noRunner.start(spec, input);
    },
    cancel: (handle) => {
      noRunner.cancel(handle);
    },
  };
  return runner;
}

const github = () => fakeGitHub({ prs: [fakePr({ number: 7, headSha: fixture.headSha })] });

async function openApp(
  opts: { exec?: Exec; runner?: AgentRunner; github?: FakeGitHub; mapOnRequest?: boolean } = {},
) {
  const app = testApp({
    home,
    roots: [root],
    github: github(),
    reviewOnOpen: true,
    ...opts,
  });
  await app.inject({ method: 'POST', url: '/api/repos/open', payload: { path: fixture.path } });
  return app;
}

const openPr = async (app: FastifyInstance) =>
  (
    await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { repo: fixture.path, pr: 7 },
    })
  ).json<Session>();

async function reviewed(app: FastifyInstance, id: number): Promise<AgentRun[]> {
  let runs: AgentRun[] = [];
  await waitUntil(async () => {
    runs = await listAgents(app, id);
    return runs.length >= BUILT_IN.length && ended(runs);
  });
  return runs;
}

describe('reviews start on their own', () => {
  it('starts a new PR session’s review once it is open, each run at the session’s head', async () => {
    const app = await openApp();
    const session = await settleSession(app, (await openPr(app)).id);
    expect(session.status).toBe('open');

    const runs = await reviewed(app, session.id);
    expect(keys(runs)).toEqual(BUILT_IN);
    expect(runs.map((r) => r.headSha)).toEqual(BUILT_IN.map(() => session.headSha));
  });

  it('starts one review when the same PR is opened twice at once', async () => {
    const runner = countingRunner();
    const app = await openApp({ runner });
    const [a, b] = await Promise.all([openPr(app), openPr(app)]);
    expect(b.id).toBe(a.id);
    await settleSession(app, a.id);
    expect(keys(await reviewed(app, a.id))).toEqual(BUILT_IN);
    await app.close();
    expect(runner.starts).toBe(BUILT_IN.length - 1);
  });

  it('starts nothing when a session whose head hasn’t moved is opened again', async () => {
    const runner = countingRunner();
    const app = await openApp({ runner });
    const session = await settleSession(app, (await openPr(app)).id);
    await reviewed(app, session.id);
    const before = runner.starts;

    expect((await openPr(app)).id).toBe(session.id);
    await app.close();
    expect(runner.starts).toBe(before);
  });

  it('starts a local session’s review when the session is created', async () => {
    const app = await openApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/local-sessions',
      payload: { repo: fixture.path },
    });
    expect(res.statusCode).toBe(200);
    const session = await settleSession(app, res.json<Session>().id);
    expect(session.status).toBe('open');

    expect(keys(await reviewed(app, session.id))).toEqual(BUILT_IN);
  });

  it('shows a failed start as an error on every card, and Retry starts the agent', async () => {
    let failing = true;
    const exec: Exec = (cmd, args, opts) =>
      failing && args.includes('.pr-review/config.json')
        ? Promise.reject(new Error('git broke'))
        : realExec(cmd, args, opts);
    const app = await openApp({ exec });
    const session = await settleSession(app, (await openPr(app)).id);

    const runs = await reviewed(app, session.id);
    expect(keys(runs)).toEqual(BUILT_IN);
    for (const run of runs) {
      expect(run.status).toBe('error');
      expect(run.error).toBe('Could not start the review: git broke');
    }

    failing = false;
    const retry = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/security/run`,
    });
    expect(retry.statusCode).toBe(200);
    const security = retry.json<AgentRun>();
    expect(security.error).not.toBe('Could not start the review: git broke');
    expect(security.headSha).toBe(session.headSha);
  });

  it('starts nothing for a session that fails to open', async () => {
    const runner = countingRunner();
    const app = await openApp({ runner });
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { repo: fixture.path, pr: 99 },
    });
    expect((await settleSession(app, res.json<Session>().id)).status).toBe('failed');
    await app.close();
    expect(runner.starts).toBe(0);
  });
});

async function pushToPr(gh: FakeGitHub, files: Record<string, string>): Promise<string> {
  const seed = join(tmp, 'seed');
  await runGit(seed, 'checkout', 'feature');
  for (const [file, content] of Object.entries(files)) writeFileSync(join(seed, file), content);
  await runGit(seed, 'add', '-A');
  await runGit(seed, 'commit', '-m', 'more');
  await runGit(seed, 'push', '--force', join(tmp, 'origin.git'), 'feature:refs/pull/7/head');
  const head = await runGit(seed, 'rev-parse', 'HEAD');
  const pr = gh.prs.get(7);
  if (pr) pr.headSha = head;
  return head;
}

async function rebaseEnded(app: FastifyInstance, id: number): Promise<RebaseState> {
  const rebase = async () =>
    (await app.inject({ method: 'GET', url: `/api/sessions/${id}` })).json<Session>().rebase;
  await waitUntil(async () => {
    const status = (await rebase())?.status;
    return status !== undefined && status !== 'running';
  });
  const done = await rebase();
  if (!done) throw new Error('the session has no rebase');
  return done;
}

const addDraft = (app: FastifyInstance, id: number, file: string, line: number) =>
  app
    .inject({
      method: 'POST',
      url: `/api/sessions/${id}/drafts`,
      payload: { file, line, body: `about ${file}:${line}` },
    })
    .then((r) => r.json<DraftView>());

const drafts = (app: FastifyInstance, id: number) =>
  app
    .inject({ method: 'GET', url: `/api/sessions/${id}/drafts` })
    .then((r) => r.json<DraftView[]>());

describe('reopening a PR session after new commits (#77)', () => {
  it('rebases it, moving its drafts, then reviews the new head', async () => {
    const gh = github();
    const app = await openApp({ github: gh });
    const session = await settleSession(app, (await openPr(app)).id);
    await reviewed(app, session.id);
    const moved = await addDraft(app, session.id, 'feature.ts', 1);
    const lost = await addDraft(app, session.id, 'README.md', 1);
    const newHead = await pushToPr(gh, {
      'feature.ts': 'export const y = 0;\nexport const x = 1;\n',
      'README.md': 'goodbye\n',
    });

    const reopened = await openPr(app);
    expect(reopened.id).toBe(session.id);
    expect(reopened.rebase?.status).toBe('running');
    const rebase = await rebaseEnded(app, session.id);
    expect(rebase.status).toBe('done');
    expect(rebase.result).toMatchObject({ toHead: newHead, reanchored: 1, flagged: 1, rerun: [] });

    const byId = new Map((await drafts(app, session.id)).map((d) => [d.id, d]));
    expect(byId.get(moved.id)).toMatchObject({ line: 2, anchoredSha: newHead, stale: false });
    expect(byId.get(lost.id)).toMatchObject({ stale: true });

    let runs: AgentRun[] = [];
    await waitUntil(async () => {
      runs = (await listAgents(app, session.id)).filter((r) => r.headSha === newHead);
      return runs.length >= BUILT_IN.length && ended(runs);
    });
    expect(keys(runs)).toEqual(BUILT_IN);
    await app.close();
  });

  it('shows a failed rebase as the Rebase button does, and starts no review', async () => {
    const gh = github();
    const runner = countingRunner();
    let failing = false;
    const exec: Exec = (cmd, args, opts) =>
      failing && args.includes('refs/pull/7/head')
        ? Promise.reject(new Error('fetch broke'))
        : realExec(cmd, args, opts);
    const app = await openApp({ github: gh, runner, exec });
    const session = await settleSession(app, (await openPr(app)).id);
    await reviewed(app, session.id);
    const before = runner.starts;
    await pushToPr(gh, { 'feature.ts': 'export const x = 2;\n' });
    failing = true;

    await openPr(app);
    const rebase = await rebaseEnded(app, session.id);
    expect(rebase).toMatchObject({ status: 'failed', error: 'fetch broke' });
    expect(rebase.steps.find((s) => s.status === 'failed')?.label).toBe('Fetching PR head');
    await app.close();
    expect(runner.starts).toBe(before);
  });

  it('while the session stays open, new commits change nothing until Rebase, which reviews nothing', async () => {
    const gh = github();
    const runner = countingRunner();
    const app = await openApp({ github: gh, runner });
    const session = await settleSession(app, (await openPr(app)).id);
    await reviewed(app, session.id);
    const before = runner.starts;
    const newHead = await pushToPr(gh, { 'feature.ts': 'export const x = 2;\n' });

    const remote = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/remote-head`,
    });
    expect(remote.json<RemoteHead>()).toEqual({ headSha: newHead, changed: true });
    const still = (
      await app.inject({ method: 'GET', url: `/api/sessions/${session.id}` })
    ).json<Session>();
    expect(still).toMatchObject({ headSha: session.headSha, rebase: null });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/rebase` });
    expect(await rebaseEnded(app, session.id)).toMatchObject({ status: 'done' });
    await app.close();
    expect(runner.starts).toBe(before);
  });
});

describe('a review with the map left until it is asked for', () => {
  const REVIEWERS = BUILT_IN.filter((key) => key !== 'cartographer');

  async function reviewedAt(app: FastifyInstance, id: number, headSha: string) {
    let runs: AgentRun[] = [];
    await waitUntil(async () => {
      runs = (await listAgents(app, id)).filter((r) => r.headSha === headSha);
      return runs.length >= REVIEWERS.length && ended(runs);
    });
    return runs;
  }

  const startMap = (app: FastifyInstance, id: number) =>
    app.inject({ method: 'POST', url: `/api/sessions/${id}/agents/cartographer/run` });

  async function runMap(app: FastifyInstance, id: number) {
    await startMap(app, id);
    await waitUntil(async () => {
      const runs = await listAgents(app, id);
      return keys(runs).includes('cartographer') && ended(runs);
    });
  }

  const rerunAll = async (app: FastifyInstance, id: number) =>
    (await app.inject({ method: 'POST', url: `/api/sessions/${id}/rerun-all` })).json<AgentRun[]>();

  it('starts the reviewers and no Cartographer when a PR is opened', async () => {
    const app = await openApp({ mapOnRequest: true });
    const session = await settleSession(app, (await openPr(app)).id);

    expect(keys(await reviewedAt(app, session.id, session.headSha))).toEqual(REVIEWERS);
  });

  it('starts the Cartographer on reopening at new commits only once the session has a map run', async () => {
    const gh = github();
    const app = await openApp({ github: gh, mapOnRequest: true });
    const session = await settleSession(app, (await openPr(app)).id);
    await reviewedAt(app, session.id, session.headSha);

    const secondHead = await pushToPr(gh, { 'feature.ts': 'export const x = 2;\n' });
    await openPr(app);
    expect(keys(await reviewedAt(app, session.id, secondHead))).toEqual(REVIEWERS);

    await runMap(app, session.id);
    const thirdHead = await pushToPr(gh, { 'feature.ts': 'export const x = 3;\n' });
    await openPr(app);
    expect(keys(await reviewedAt(app, session.id, thirdHead))).toEqual(BUILT_IN);
  });

  it('starts the Cartographer on Re-run everything only once the session has a map run', async () => {
    const app = await openApp({ mapOnRequest: true });
    const session = await settleSession(app, (await openPr(app)).id);
    await reviewedAt(app, session.id, session.headSha);

    expect(keys(await rerunAll(app, session.id))).toEqual(REVIEWERS);
    await reviewedAt(app, session.id, session.headSha);

    await runMap(app, session.id);
    expect(keys(await rerunAll(app, session.id))).toEqual(BUILT_IN);
  });

  it('refuses to start the Cartographer during a rebase, then starts it at the new head', async () => {
    const gh = github();
    const rebaseFetch = Promise.withResolvers<undefined>();
    let holdFetch = false;
    const exec: Exec = async (cmd, args, opts) => {
      if (holdFetch && args.includes('refs/pull/7/head')) await rebaseFetch.promise;
      return realExec(cmd, args, opts);
    };
    const app = await openApp({ github: gh, exec, mapOnRequest: true });
    const session = await settleSession(app, (await openPr(app)).id);
    await reviewedAt(app, session.id, session.headSha);
    const newHead = await pushToPr(gh, { 'feature.ts': 'export const x = 2;\n' });
    holdFetch = true;
    expect((await openPr(app)).rebase?.status).toBe('running');

    const refused = await startMap(app, session.id);
    expect(refused.statusCode).toBe(423);
    expect(refused.json()).toEqual({ error: 'Wait for the rebase or refresh to finish' });
    expect(keys(await listAgents(app, session.id))).toEqual(REVIEWERS);

    rebaseFetch.resolve(undefined);
    await reviewedAt(app, session.id, newHead);
    await runMap(app, session.id);
    const runs = await listAgents(app, session.id);
    const mapRuns = runs.filter((run) => run.agentKey === 'cartographer');
    expect(mapRuns.map((run) => run.headSha)).toEqual([newHead]);
  });
});
