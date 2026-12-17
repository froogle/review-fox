import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createCliRunner } from '../../agents/cliRunner';
import type { SpawnAgent } from '../../agents/spawn';
import type { Draft } from '../../drafts/drafts';
import type { Session } from '../../sessions/session';
import { fakeClaude, loadTranscript, withResult } from '../../testing/fakeClaude';
import { type FakeGitHub, fakeGitHub, fakePr } from '../../testing/fakeGitHub';
import {
  createSessionAndWait,
  type FixtureRepo,
  lines,
  listAgents,
  makeFixtureRepo,
  makeTempHome,
  runGit,
  waitUntil,
} from '../../testing/fixtures';
import { testApp } from '../../testing/testApp';

// #79: a later review of a PR looks only at what's new since the last reviewed head.

let tmp: string;
let home: string;
let root: string;
let seed: string;
let removeTmp: () => void;
let fixture: FixtureRepo;

const PR = 8;

beforeEach(async () => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
  seed = join(tmp, 'seed');
  fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), PR, {
    baseFiles: { '.pr-review/config.json': '{ "largePrThreshold": 20 }\n' },
    pr: (s) => {
      writeFileSync(join(s, 'a.ts'), 'export const a = 1;\n');
      writeFileSync(join(s, 'b.ts'), 'export const b = 1;\n');
    },
  });
});

afterEach(() => {
  removeTmp();
});

const securitySample = loadTranscript('security-sample');
const cartographerSample = loadTranscript('cartographer-sample');

const nameA = { severity: 'minor', file: 'a.ts', line: 1, title: 'Name a', body: 'Name a.' };

// The app, with each Security run's prompt recorded; every reviewer finds what `findings` holds
// when it runs (one issue on a.ts unless a test changes it).
function setup(extra: { github?: FakeGitHub; reviewOnOpen?: boolean } = {}) {
  const prompts: string[] = [];
  const findings = { current: [nameA] };
  const spawn: SpawnAgent = (cmd, args, opts) => {
    const system = args[args.indexOf('--append-system-prompt') + 1] ?? '';
    if (system.includes('Cartographer') || system.includes('base architecture map'))
      return fakeClaude({ events: cartographerSample })(cmd, args, opts);
    if (system.startsWith('You are the Security reviewer')) prompts.push(opts.stdin ?? '');
    const output = { summary: 'Done.', findings: findings.current, rulesUsed: [] };
    return fakeClaude({ events: withResult(securitySample, { structured_output: output }) })(
      cmd,
      args,
      opts,
    );
  };
  const app = testApp({
    home,
    roots: [root],
    github: fakeGitHub({ prs: [fakePr({ number: PR })] }),
    runner: createCliRunner({ spawn, userHome: '/home/user' }),
    ...extra,
  });
  return { app, prompts, findings };
}

// Waits until every run started after `after` has ended.
async function finished(app: FastifyInstance, id: number, after: number) {
  await waitUntil(async () => {
    const runs = await listAgents(app, id);
    return (
      runs.some((r) => r.id > after) &&
      runs.every((r) => r.id > after && (r.status === 'done' || r.status === 'error'))
    );
  });
}

const lastRunId = async (app: FastifyInstance, id: number) =>
  Math.max(0, ...(await listAgents(app, id)).map((r) => r.id));

// POST /review, or `rerunAll` (POST /rerun-all with it as the body), then waits for the runs.
async function review(app: FastifyInstance, id: number, { rerunAll }: { rerunAll?: object } = {}) {
  const url = rerunAll ? 'rerun-all' : 'review';
  const payload = rerunAll ?? {};
  const after = await lastRunId(app, id);
  const res = await app.inject({ method: 'POST', url: `/api/sessions/${id}/${url}`, payload });
  expect(res.statusCode).toBe(200);
  await finished(app, id, after);
}

async function openSession(app: FastifyInstance): Promise<Session> {
  await app.inject({ method: 'POST', url: '/api/repos/open', payload: { path: fixture.path } });
  return createSessionAndWait(app, fixture.path, PR);
}

async function rebase(app: FastifyInstance, id: number) {
  await app.inject({ method: 'POST', url: `/api/sessions/${id}/rebase` });
  await waitUntil(async () => {
    const s = (await app.inject({ method: 'GET', url: `/api/sessions/${id}` })).json<Session>();
    return s.rebase !== null && s.rebase.status !== 'running';
  });
}

// Commits `files` on the PR branch (after `reset`, a rewrite of its history) and publishes it.
async function pushToPr(files: Record<string, string>, reset?: string) {
  await runGit(seed, 'checkout', 'feature');
  if (reset !== undefined) await runGit(seed, 'reset', '--hard', reset);
  for (const [file, content] of Object.entries(files)) writeFileSync(join(seed, file), content);
  await runGit(seed, 'add', '-A');
  await runGit(seed, 'commit', '-m', 'more');
  await runGit(seed, 'push', '--force', join(tmp, 'origin.git'), `feature:refs/pull/${PR}/head`);
  return runGit(seed, 'rev-parse', 'HEAD');
}

const draftsOf = async (app: FastifyInstance, id: number) =>
  (await app.inject({ method: 'GET', url: `/api/sessions/${id}/drafts` })).json<Draft[]>();

// The prompt's "Diff" section: what the reviewer is asked to review.
const diffOf = (prompt: string) => prompt.slice(prompt.lastIndexOf('### Diff'));

describe('later reviews', () => {
  it('gives a PR’s first review the full diff', async () => {
    const { app, prompts } = setup();
    const session = await openSession(app);
    await review(app, session.id);

    const diff = diffOf(prompts[0] ?? '');
    expect(diff).toContain('+export const a = 1;');
    expect(diff).toContain('+export const b = 1;');
    expect(prompts[0]).not.toContain('since the last review');
    await app.close();
  });

  it('after new commits on top, gives only the diff between the two heads, with the full file list and prior issues', async () => {
    const { app, prompts } = setup();
    const session = await openSession(app);
    await review(app, session.id);
    // Accept the finding, so it is a prior issue.
    const drafts = (
      await app.inject({ method: 'GET', url: `/api/sessions/${session.id}/drafts` })
    ).json<{ id: number }[]>();
    for (const d of drafts)
      await app.inject({
        method: 'PATCH',
        url: `/api/sessions/${session.id}/drafts/${d.id}`,
        payload: { state: 'accepted' },
      });

    await pushToPr({ 'c.ts': 'export const c = 1;\n' });
    await rebase(app, session.id);
    await review(app, session.id);

    const prompt = prompts.at(-1) ?? '';
    const diff = diffOf(prompt);
    expect(diff).toContain('+export const c = 1;');
    expect(diff).not.toContain('export const a = 1;');
    expect(diff).not.toContain('export const b = 1;');
    expect(prompt).toContain(`since the last review at ${session.headSha.slice(0, 7)}`);
    expect(prompt).toContain('Review only the diff given');
    // The PR's full file list, and the prior issue.
    const files = prompt.slice(prompt.indexOf('### PR files'), prompt.lastIndexOf('### Diff'));
    expect(files).toContain('a.ts');
    expect(files).toContain('b.ts');
    expect(files).toContain('c.ts');
    expect(prompt).toMatch(/### Prior issues\n- a\.ts:1 \(accepted/);
    await app.close();
  });

  it('after a force-push, gives the PR diff of only the files whose changes differ', async () => {
    const { app, prompts } = setup();
    const session = await openSession(app);
    await review(app, session.id);

    await pushToPr({ 'a.ts': 'export const a = 2;\n', 'b.ts': 'export const b = 1;\n' }, 'HEAD~1');
    await rebase(app, session.id);
    await review(app, session.id);

    const prompt = prompts.at(-1) ?? '';
    const diff = diffOf(prompt);
    expect(diff).toContain('+export const a = 2;');
    expect(diff).not.toContain('b.ts');
    expect(prompt).toContain('rewritten');
    await app.close();
  });

  it('leaves out what merging the base in brought, which isn’t the PR’s', async () => {
    const { app, prompts } = setup();
    const session = await openSession(app);
    await review(app, session.id);
    await runGit(seed, 'checkout', 'feature');
    await runGit(seed, 'merge', '--no-edit', 'main');
    await pushToPr({ 'c.ts': 'export const c = 1;\n' });
    await rebase(app, session.id);
    await review(app, session.id);

    const diff = diffOf(prompts.at(-1) ?? '');
    expect(diff).toContain('+export const c = 1;');
    expect(diff).not.toContain('later.md');
    await app.close();
  });

  it('finds the last reviewed head in a closed session of the PR', async () => {
    const { app, prompts } = setup();
    const first = await openSession(app);
    await review(app, first.id);
    await app.inject({ method: 'POST', url: `/api/sessions/${first.id}/close` });

    await pushToPr({ 'c.ts': 'export const c = 1;\n' });
    const second = await createSessionAndWait(app, fixture.path, PR);
    expect(second.id).not.toBe(first.id);
    await review(app, second.id);

    const diff = diffOf(prompts.at(-1) ?? '');
    expect(diff).toContain('+export const c = 1;');
    expect(diff).not.toContain('export const a = 1;');
    await app.close();
  });

  it('gives the full diff when Re-run everything asks to review the whole PR', async () => {
    const { app, prompts } = setup();
    const session = await openSession(app);
    await review(app, session.id);
    await pushToPr({ 'c.ts': 'export const c = 1;\n' });
    await rebase(app, session.id);

    await review(app, session.id, { rerunAll: { wholePr: true } });

    const diff = diffOf(prompts.at(-1) ?? '');
    expect(diff).toContain('+export const a = 1;');
    expect(diff).toContain('+export const c = 1;');
    await app.close();
  });

  it('follows the large-PR rule for a large set of new commits', async () => {
    const { app, prompts } = setup();
    const session = await openSession(app);
    await review(app, session.id);
    const head = await pushToPr({ 'c.ts': lines(30) });
    await rebase(app, session.id);
    await review(app, session.id);

    const diff = diffOf(prompts.at(-1) ?? '');
    expect(diff).toContain('this is a large PR (30 changed lines');
    expect(diff).toContain(`git diff ${session.headSha} ${head} -- <path>`);
    await app.close();
  });

  it('reviews only what is new when a session is reopened after new commits (#77)', async () => {
    const gh = fakeGitHub({ prs: [fakePr({ number: PR, headSha: fixture.headSha })] });
    const { app, prompts } = setup({ github: gh, reviewOnOpen: true });
    const session = await openSession(app);
    await finished(app, session.id, 0);

    const after = await lastRunId(app, session.id);
    const head = await pushToPr({ 'c.ts': 'export const c = 1;\n' });
    const pr = gh.prs.get(PR);
    if (pr) pr.headSha = head;
    await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { repo: fixture.path, pr: PR },
    });
    await finished(app, session.id, after);

    const prompt = prompts.at(-1) ?? '';
    const diff = diffOf(prompt);
    expect(diff).toContain('+export const c = 1;');
    expect(diff).not.toContain('export const a = 1;');
    expect(prompt).toContain(`since the last review at ${session.headSha.slice(0, 7)}`);
    await app.close();
  });

  it('keeps the full review’s untouched suggestions when a later review finds nothing new', async () => {
    const { app, findings } = setup();
    const session = await openSession(app);
    await review(app, session.id);
    const before = (await draftsOf(app, session.id)).filter((d) => d.state === 'suggested');
    expect(before.length).toBeGreaterThan(0);

    await pushToPr({ 'c.ts': 'export const c = 1;\n' });
    await rebase(app, session.id);
    findings.current = [];
    await review(app, session.id);

    const after = (await draftsOf(app, session.id)).filter((d) => d.state === 'suggested');
    expect(after.map((d) => d.id).toSorted((x, y) => x - y)).toEqual(
      before.map((d) => d.id).toSorted((x, y) => x - y),
    );
    await app.close();
  });

  it('replaces a later review’s suggestions when it is retried at the same head, keeping the full review’s', async () => {
    const { app, findings } = setup();
    const session = await openSession(app);
    await review(app, session.id);
    const security = async () =>
      (await draftsOf(app, session.id))
        .filter((d) => d.agentKey === 'security' && d.state === 'suggested')
        .map((d) => d.body)
        .toSorted((x, y) => x.localeCompare(y));

    await pushToPr({ 'c.ts': 'export const c = 1;\n' });
    await rebase(app, session.id);
    const nameC = { ...nameA, file: 'c.ts', title: 'Name c', body: 'Name c.' };
    findings.current = [nameC];
    await review(app, session.id);
    expect(await security()).toEqual(['**Name a**\n\nName a.', '**Name c**\n\nName c.']);

    findings.current = [{ ...nameC, title: 'Rename c', body: 'Rename c.' }];
    const retry = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/security/run`,
      payload: {},
    });
    const { id } = retry.json<{ id: number }>();
    await waitUntil(async () =>
      (await listAgents(app, session.id)).some((r) => r.id === id && r.status === 'done'),
    );

    expect(await security()).toEqual(['**Name a**\n\nName a.', '**Rename c**\n\nRename c.']);
    await app.close();
  });
});
