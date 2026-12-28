import { join } from 'node:path';

import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';

import { collect } from '../testing/fixtures';
import { makeSessionApiHome, type SessionApiHome } from '../testing/sessionApi.contract.fixtures';
import * as reviewApi from './api';
import {
  type AgentEvent,
  type AgentHandle,
  type AgentInput,
  type AgentRunner,
  type AgentSpec,
  BadPrRef,
  createReviewApi,
  NoGitHubRemote,
  NotARepo,
  type OpeningSession,
  type OpenSessionInput,
  type ReviewApi,
  type Session,
  SessionNotOpen,
  type Usage,
} from './api';

let home: SessionApiHome | undefined;

afterEach(() => {
  home?.close();
  home = undefined;
});

const USAGE: Usage = {
  inputTokens: 120,
  freshInputTokens: 20,
  cacheReadTokens: 90,
  cacheCreationTokens: 10,
  outputTokens: 30,
  numTurns: 2,
  costUsd: null,
};

const finding = (title: string) => ({
  severity: 'major',
  file: 'feature.ts',
  line: 1,
  title,
  body: `${title}: details.`,
});

function contractRunner(findings: Record<string, string[]>, usage: Usage) {
  let release = () => {};
  const released = new Promise<void>((r) => (release = r));
  const runner: AgentRunner = {
    provider: 'contract-provider',
    start<T>(spec: AgentSpec<T>, _input: AgentInput): AgentHandle<T> {
      async function* events(): AsyncGenerator<AgentEvent<T>> {
        yield { type: 'status', status: 'working' };
        await released;
        const read = spec.readOutput({
          summary: 'S.',
          findings: (findings[spec.key] ?? []).map(finding),
          rulesUsed: [{ name: 'Security checklist', source: 'default' }],
        });
        if ('problem' in read) {
          yield { type: 'status', status: 'error', error: read.problem };
          return;
        }
        yield { type: 'usage', usage };
        yield { type: 'result', output: read.output, usage, model: 'contract-model' };
        yield { type: 'status', status: 'done' };
      }
      return { events: events() };
    },
    cancel: () => {},
  };
  return { runner, release };
}

async function openApi() {
  home = await makeSessionApiHome();
  const { runner, release } = contractRunner({ security: ['Injection', 'Secret'] }, USAGE);
  const api = createReviewApi({ ...home.options, runner });
  return { api, release, repoPath: home.repoPath, prUrl: home.prUrl };
}

async function openAndWait(api: ReviewApi, input: OpenSessionInput): Promise<Session> {
  return (await api.openSession(input)).done;
}

describe('the session API contract', () => {
  it('exports its session entry points', async () => {
    expect(Object.keys(reviewApi)).toEqual(
      expect.arrayContaining(['NotARepo', 'BadPrRef', 'NoGitHubRemote']),
    );
    expect(NotARepo.prototype).toBeInstanceOf(Error);
    expect(BadPrRef.prototype).toBeInstanceOf(Error);
    expect(NoGitHubRemote.prototype).toBeInstanceOf(Error);

    const { api } = await openApi();
    for (const m of ['openSession', 'closeSession'] as const)
      expect(typeof api[m], m).toBe('function');

    expectTypeOf<OpenSessionInput>().toExtend<{ repo: string; pr: string | number }>();
    expectTypeOf<{ repo: string; pr: number }>().toExtend<OpenSessionInput>();
    expectTypeOf<{ repo: string; pr: string }>().toExtend<OpenSessionInput>();
    expectTypeOf<OpeningSession>().toExtend<{ session: Session; done: Promise<Session> }>();
    expectTypeOf<ReviewApi['openSession']>().returns.resolves.toExtend<OpeningSession>();
    expectTypeOf<ReviewApi['closeSession']>().toBeCallableWith(7);
    expectTypeOf<ReviewApi['closeSession']>().returns.resolves.toExtend<Session | undefined>();
  });

  it('opens a PR, reviews it, and closes it, through the API alone', async () => {
    const { api, release, repoPath } = await openApi();

    const opening = await api.openSession({ repo: repoPath, pr: 7 });
    const session = await opening.done;
    expect(session.status).toBe('open');
    expect(opening.session.id).toBe(session.id);

    const handle = await api.startReview(session);
    release();
    const comments = (await collect(handle.events)).filter((e) => e.type === 'comment');
    expect(comments.length).toBeGreaterThan(0);
    for (const e of comments) expect(e.comment.source.provider).toBe('contract-provider');

    expect((await api.closeSession(session.id))?.status).toBe('closed');
    await expect(api.startReview(session)).rejects.toThrow(SessionNotOpen);
  });

  it('gives closed again when an already closed session is closed', async () => {
    const { api, repoPath } = await openApi();
    const session = await openAndWait(api, { repo: repoPath, pr: 7 });

    await api.closeSession(session.id);

    expect((await api.closeSession(session.id))?.status).toBe('closed');
  });

  it('gives the same session when the same PR is opened twice', async () => {
    const { api, repoPath } = await openApi();

    const first = await openAndWait(api, { repo: repoPath, pr: 7 });
    const second = await openAndWait(api, { repo: repoPath, pr: 7 });

    expect(second.id).toBe(first.id);
  });

  it('opens the same session for a number, "#7" and the PR URL', async () => {
    const { api, repoPath, prUrl } = await openApi();

    const ids = [];
    for (const pr of [7, '#7', prUrl])
      ids.push((await openAndWait(api, { repo: repoPath, pr })).id);

    expect(new Set(ids).size).toBe(1);
  });

  it('gives a failed session with an error for a PR GitHub does not know', async () => {
    const { api, repoPath } = await openApi();

    const session = await openAndWait(api, { repo: repoPath, pr: 99 });

    expect(session.status).toBe('failed');
    expect(session.error).toEqual(expect.any(String));
    expect(session.error).not.toBe('');
  });

  it('gives undefined when closing a session that does not exist', async () => {
    const { api } = await openApi();

    expect(await api.closeSession(999_999)).toBeUndefined();
  });

  it('refuses a PR reference it cannot read', async () => {
    const { api, repoPath } = await openApi();

    await expect(api.openSession({ repo: repoPath, pr: 'nonsense' })).rejects.toThrow(BadPrRef);
  });

  it('refuses a repo path that does not exist', async () => {
    const { api, repoPath } = await openApi();

    await expect(api.openSession({ repo: join(repoPath, '..', 'nope'), pr: 7 })).rejects.toThrow(
      NotARepo,
    );
  });

  it('refuses a folder that is not a git repo', async () => {
    const { api, repoPath } = await openApi();

    await expect(api.openSession({ repo: join(repoPath, '..'), pr: 7 })).rejects.toThrow(NotARepo);
  });
});
