import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type AgentEvent, type AgentRunner, EventQueue } from '../agents/runner';
import { fakeGitHub, fakePr } from '../testing/fakeGitHub';
import { makeFixtureRepo } from '../testing/fixtures';
import { openTestSession, testApp } from '../testing/testApp';

// The HTTP contract for expected errors: every route answers a missing session, repo, run,
// diagram or draft, bad input and conflicts with its own status and message, which the UI shows.

let tmp: string;
let app: FastifyInstance;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'review-fox-routes-'));
  app = testApp({ home: join(tmp, 'home'), roots: [tmp] });
});

afterEach(async () => {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const missing: [Method, string, object | undefined, number, string][] = [
  ['GET', '/api/sessions/99', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/close-check', undefined, 404, 'No such session'],
  ['POST', '/api/sessions/99/close', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/agents', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/files', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/size', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/config', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/diff?path=a.ts', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/file?path=a.ts', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/drafts', undefined, 404, 'No such session'],
  ['POST', '/api/sessions/99/drafts', { file: 'a.ts', line: 1, body: 'x' }, 404, 'No such session'],
  ['PATCH', '/api/sessions/99/drafts/1', { body: 'x' }, 404, 'No such draft'],
  ['DELETE', '/api/sessions/99/drafts/1', undefined, 404, 'No such draft'],
  ['GET', '/api/sessions/99/remote-head', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/review-threads', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/post-preview', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/posted-reviews', undefined, 404, 'No such session'],
  ['POST', '/api/sessions/99/review', undefined, 404, 'No such open session'],
  ['POST', '/api/sessions/99/rerun-all', undefined, 404, 'No such open session'],
  ['POST', '/api/sessions/99/rebase', undefined, 404, 'No such open session'],
  ['DELETE', '/api/sessions/99/rebase', undefined, 404, 'No such session'],
  ['POST', '/api/sessions/99/agents/security/run', undefined, 404, 'No such open session or agent'],
  [
    'POST',
    '/api/sessions/99/agents/security/terminal',
    undefined,
    404,
    'No such open session or agent, or no hc terminals',
  ],
  ['GET', '/api/sessions/99/runs/1/transcript', undefined, 404, 'No such run'],
  ['GET', '/api/sessions/99/diagram', undefined, 404, 'No diagram yet'],
  [
    'PUT',
    '/api/sessions/99/diagram/layout',
    { positions: {}, layers: {}, groups: {} },
    404,
    'No diagram yet',
  ],
  ['DELETE', '/api/sessions/99/diagram/layout', undefined, 404, 'No diagram yet'],
  [
    'POST',
    '/api/sessions/99/diagram/expand',
    { nodeId: 'n1' },
    404,
    'No such open session or diagram node',
  ],
  ['GET', '/api/sessions/99/diagram/chat', undefined, 404, 'No such session'],
  ['GET', '/api/sessions/99/diagram/chat/n1', undefined, 404, 'No such session'],
  ['DELETE', '/api/sessions/99/diagram/chat/n1', undefined, 404, 'No such open session'],
  [
    'POST',
    '/api/sessions/99/diagram/chat',
    { nodeId: 'n1', message: 'Why?' },
    404,
    'No such open session',
  ],
  ['GET', '/api/sessions/99/export', undefined, 404, 'No such local session'],
  ['POST', '/api/sessions/99/refresh-snapshot', undefined, 404, 'No such open local session'],
  [
    'GET',
    `/api/local-bases?repo=${encodeURIComponent('/nowhere')}`,
    undefined,
    404,
    'Repo not opened',
  ],
  ['POST', '/api/local-sessions', { repo: '/nowhere' }, 404, 'Repo not opened'],
  ['POST', '/api/sessions', { repo: '/nowhere', pr: 7 }, 404, 'Repo not opened'],
  ['GET', `/api/prs?repo=${encodeURIComponent('/nowhere')}&q=x`, undefined, 404, 'Repo not opened'],
  [
    'GET',
    `/api/repo-prs?repo=${encodeURIComponent('/nowhere')}`,
    undefined,
    404,
    'Repo not opened',
  ],
  ['POST', '/api/repos/open', { path: '/nowhere' }, 404, 'Not a repo under the configured roots'],
];

describe('routes for things that do not exist', () => {
  it.each(missing)('%s %s answers %#', async (method, url, payload, status, error) => {
    const res = await app.inject({
      method,
      url,
      ...(payload && { payload }),
    });
    expect({ status: res.statusCode, body: res.json<unknown>() }).toEqual({
      status,
      body: { error },
    });
  });
});

// Every agent stays running, so a second run or a rebase conflicts with it.
const busyRunner: AgentRunner = {
  start: () => ({ events: new EventQueue<AgentEvent<never>>() }),
  cancel: () => {
    // The app is closing; nothing reads the run's events any more.
  },
};

describe('routes for bad input and conflicts', () => {
  let repo: string;
  let session: string; // its URL

  beforeEach(async () => {
    await app.close(); // this block's app has a repo, a session and agents that keep running
    repo = join(tmp, 'develops', 'widgets');
    await makeFixtureRepo(tmp, repo);
    const opened = await openTestSession(
      {
        home: join(tmp, 'home'),
        roots: [join(tmp, 'develops')],
        github: fakeGitHub({ prs: [fakePr({ number: 7 })] }),
        runner: busyRunner,
      },
      repo,
    );
    app = opened.app;
    session = `/api/sessions/${opened.session.id}`;
  });

  const answer = async (method: Method, url: string, payload?: object) => {
    const res = await app.inject({ method, url, ...(payload && { payload }) });
    return { status: res.statusCode, body: res.json<unknown>() };
  };

  it('answers 400 to a PR reference, base or prompt it cannot use', async () => {
    expect(await answer('POST', '/api/sessions', { repo, pr: 'nonsense' })).toEqual({
      status: 400,
      body: { error: 'Not a PR number or URL: nonsense' },
    });
    expect(await answer('POST', '/api/local-sessions', { repo, base: 'nowhere' })).toEqual({
      status: 400,
      body: { error: 'Not a branch or commit in this repo: nowhere' },
    });
    expect(await answer('PUT', `${session}/agents/security/prompt`, { text: ' ' })).toEqual({
      status: 400,
      body: { error: 'The prompt is empty: use Reset to default to go back to the default' },
    });
  });

  it('answers 409 to a second run of an agent and to a rebase while it runs', async () => {
    expect(await answer('POST', `${session}/agents/security/run`)).toMatchObject({ status: 200 });
    expect(await answer('POST', `${session}/agents/security/run`)).toEqual({
      status: 409,
      body: { error: 'Security is already running' },
    });
    expect(await answer('POST', `${session}/rebase`)).toEqual({
      status: 409,
      body: { error: 'Wait for the running agents to finish' },
    });
  });

  it('answers 409 to the second of two quick re-runs of everything', async () => {
    const both = await Promise.all([
      answer('POST', `${session}/rerun-all`),
      answer('POST', `${session}/rerun-all`),
    ]);
    expect(both.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([200, 409]);
  });

  it("leaves a request that fails its schema to Fastify's own answer", async () => {
    expect(await answer('POST', '/api/sessions', { repo })).toEqual({
      status: 400,
      body: {
        statusCode: 400,
        code: 'FST_ERR_VALIDATION',
        error: 'Bad Request',
        message: "body must have required property 'pr'",
      },
    });
  });
});
