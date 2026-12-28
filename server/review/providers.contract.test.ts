import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';

import { collect } from '../testing/fixtures';
import { openReviewSession, type ReviewSession } from '../testing/reviewApi.contract.fixtures';
import * as reviewApi from './api';
import {
  type AgentEvent,
  type AgentHandle,
  type AgentInput,
  type AgentRunner,
  type AgentSpec,
  createReviewApi,
  type ReviewApi,
  type ReviewApiOptions,
  type ReviewEvent,
  type ReviewStartOptions,
  type Session,
  UnknownProvider,
  type Usage,
} from './api';

let opened: ReviewSession | undefined;

afterEach(async () => {
  await opened?.close();
  opened = undefined;
});

const NO_USAGE: Usage = {
  inputTokens: 0,
  freshInputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  numTurns: 0,
  costUsd: null,
};

const finding = (title: string) => ({
  severity: 'major',
  file: 'feature.ts',
  line: 1,
  title,
  body: `${title}: details.`,
});

function contractRunner(
  provider: string,
  { model = 'contract-model', modelFor }: Pick<AgentRunner, 'modelFor'> & { model?: string | null },
): AgentRunner {
  return {
    provider,
    ...(modelFor && { modelFor }),
    start<T>(spec: AgentSpec<T>, _input: AgentInput): AgentHandle<T> {
      async function* events(): AsyncGenerator<AgentEvent<T>> {
        yield { type: 'status', status: 'working' };
        await Promise.resolve();
        const read = spec.readOutput({
          summary: 'S.',
          findings: spec.key === 'security' ? [finding('Injection')] : [],
          rulesUsed: [],
        });
        if ('problem' in read) {
          yield { type: 'status', status: 'error', error: read.problem };
          return;
        }
        yield { type: 'result', output: read.output, usage: NO_USAGE, model };
        yield { type: 'status', status: 'done' };
      }
      return { events: events() };
    },
    cancel: () => {},
  };
}

async function openApi(other: AgentRunner = contractRunner('contract-other', {})) {
  opened = await openReviewSession();
  const runner = contractRunner('contract-default', {});
  const api = createReviewApi({ ...opened.options, runner, providers: [other] });
  return { api, session: opened.session };
}

const runOptions = { extraInstructions: null, regenerateBaseMap: false };

const startsWith = {
  startReview: (api: ReviewApi, session: Session, opts: ReviewStartOptions) =>
    api.startReview(session, opts),
  rerunAll: (api: ReviewApi, session: Session, opts: ReviewStartOptions) =>
    api.rerunAll(session, { wholePr: false, regenerateBaseMap: false, ...opts }),
  startAgent: (api: ReviewApi, session: Session, opts: ReviewStartOptions) =>
    api.startAgent(session, 'security', { ...runOptions, ...opts }),
};
const starts = Object.entries(startsWith);

const commentSources = (events: ReviewEvent[]) =>
  events.flatMap((e) => (e.type === 'comment' ? [e.comment.source] : []));

describe('the providers contract', () => {
  it('exports UnknownProvider', () => {
    expect(Object.keys(reviewApi)).toEqual(expect.arrayContaining(['UnknownProvider']));
  });

  it('takes options with env in place of a runner, and named providers', () => {
    expectTypeOf<
      Omit<ReviewApiOptions, 'runner' | 'env' | 'providers'> & { env: typeof process.env }
    >().toExtend<ReviewApiOptions>();
    expectTypeOf<
      Omit<ReviewApiOptions, 'providers'> & { providers: AgentRunner[] }
    >().toExtend<ReviewApiOptions>();
    expectTypeOf<{ provider: string }>().toExtend<ReviewStartOptions>();
    expectTypeOf<Record<string, never>>().toExtend<ReviewStartOptions>();
  });

  it('starts agents with Claude Code when given env and no runner', async () => {
    opened = await openReviewSession();

    const api = createReviewApi({ ...opened.options, env: {} });

    expect(api.runner.provider).toBe('claude-code');
  });

  it('is refused when given neither a runner nor env', async () => {
    opened = await openReviewSession();
    const { options } = opened;

    expect(() => createReviewApi(options)).toThrow(/runner/);
  });

  it.each(starts)('%s on a named provider gives comments that name it', async (_, start) => {
    const { api, session } = await openApi();

    const handle = await start(api, session, { provider: 'contract-other' });
    if (!handle) throw new Error('nothing started');
    const sources = commentSources(await collect(handle.events));

    expect(sources.length).toBeGreaterThan(0);
    for (const s of sources) expect(s.provider).toBe('contract-other');
  });

  it.each(starts)('%s refuses a provider name it was not given', async (_, start) => {
    const { api, session } = await openApi();

    await expect(start(api, session, { provider: 'nobody' })).rejects.toThrow(UnknownProvider);
  });

  it('says a comment has no model when its runner cannot tell and reports none', async () => {
    const { api, session } = await openApi(
      contractRunner('contract-other', { model: null, modelFor: () => null }),
    );

    const handle = await api.startAgent(session, 'security', {
      ...runOptions,
      provider: 'contract-other',
    });
    if (!handle) throw new Error('security not started');
    const sources = commentSources(await collect(handle.events));

    expect(sources.map((s) => s.model)).toEqual([null]);
  });
});
