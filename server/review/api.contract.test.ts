import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';

import { collect } from '../testing/fixtures';
import { openReviewSession, type ReviewSession } from '../testing/reviewApi.contract.fixtures';
import * as reviewApi from './api';
import {
  ActiveRunError,
  type AgentEvent,
  type AgentHandle,
  type AgentInput,
  type AgentRunner,
  type AgentSpec,
  createReviewApi,
  type ReviewApi,
  type ReviewEvent,
  SessionNotOpen,
  type Usage,
} from './api';

let opened: ReviewSession | undefined;

afterEach(async () => {
  await opened?.close();
  opened = undefined;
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

function contractRunner(findings: Record<string, string[]>, usage: Usage | null) {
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
        if (usage) yield { type: 'usage', usage };
        yield {
          type: 'result',
          output: read.output,
          usage: usage ?? NO_USAGE,
          model: 'contract-model',
        };
        yield { type: 'status', status: 'done' };
      }
      return { events: events() };
    },
    cancel: () => {},
  };
  return { runner, release };
}

async function openApi(usage: Usage | null = USAGE) {
  opened = await openReviewSession();
  const { runner, release } = contractRunner({ security: ['Injection', 'Secret'] }, usage);
  const api = createReviewApi({ ...opened.options, runner });
  return { api, release, session: opened.session };
}

const runOptions = { extraInstructions: null, regenerateBaseMap: false };

async function securityEvents(usage: Usage | null = USAGE) {
  const { api, release, session } = await openApi(usage);
  const handle = await api.startAgent(session, 'security', runOptions);
  if (!handle) throw new Error('security not started');
  const [run] = handle.runs;
  if (!run) throw new Error('no run');
  release();
  const events = await collect(handle.events);
  return { run, events };
}

describe('the review API contract', () => {
  it('exports its entry points', () => {
    expect(Object.keys(reviewApi)).toEqual(
      expect.arrayContaining([
        'createReviewApi',
        'ActiveRunError',
        'ConfigError',
        'OverrideError',
        'SessionNotOpen',
      ]),
    );
  });

  it('offers its methods', async () => {
    const { api } = await openApi();
    const methods = [
      'startReview',
      'rerunAll',
      'startAgent',
      'reviewOnOpen',
      'setup',
      'diffSize',
      'overriddenAgents',
      'latest',
      'running',
      'anyRunning',
      'get',
      'transcript',
      'subscribe',
      'closed',
      'sessionSignal',
      'cancelSession',
      'stopAll',
    ] as const;

    for (const m of methods) expect(typeof api[m], m).toBe('function');
    expectTypeOf(api).toExtend<Record<(typeof methods)[number], unknown>>();
  });

  it("yields one comment per finding, each before its run's ending, each saying what produced it", async () => {
    const { run, events } = await securityEvents();

    const forRun = events.filter(
      (e) =>
        (e.type === 'comment' && e.comment.runId === run.id) ||
        (e.type === 'agent-ended' && e.run.id === run.id),
    );
    expect(forRun.map((e) => e.type)).toEqual(['comment', 'comment', 'agent-ended']);
    for (const e of forRun) {
      if (e.type !== 'comment') continue;
      const { provider, model, rules, runTokens } = e.comment.source;
      expect(provider).toBe('contract-provider');
      expect(model).toBe('contract-model');
      expect(rules).toEqual([{ name: 'Security checklist', source: 'default' }]);
      if (runTokens === 'unknown') throw new Error('tokens not reported');
      for (const k of ['input', 'freshInput', 'cacheRead', 'cacheCreation', 'output'] as const)
        expect(typeof runTokens[k], k).toBe('number');
    }
    expectTypeOf<Extract<ReviewEvent, { type: 'comment' }>['comment']>().toExtend<{
      id: number;
      runId: number;
      file: string;
      line: number;
      title: string;
      body: string;
      source: {
        provider: string;
        model: string | null;
        rules: { name: string; source: string }[];
        runTokens:
          | 'unknown'
          | {
              input: number;
              freshInput: number;
              cacheRead: number;
              cacheCreation: number;
              output: number;
            };
      };
    }>();
    expectTypeOf<Extract<ReviewEvent, { type: 'agent-ended' }>['run']>().toExtend<{
      id: number;
      status: string;
    }>();
  });

  it("says a run's tokens are unknown when its runner reports none", async () => {
    const { run, events } = await securityEvents(null);

    const tokens = events.flatMap((e) =>
      e.type === 'comment' && e.comment.runId === run.id ? [e.comment.source.runTokens] : [],
    );
    expect(tokens).toEqual(['unknown', 'unknown']);
  });

  it('refuses a second re-run while the first is still running', async () => {
    const { api, release, session } = await openApi();
    const first = await api.rerunAll(session, { wholePr: false, regenerateBaseMap: false });

    await expect(
      api.rerunAll(session, { wholePr: false, regenerateBaseMap: false }),
    ).rejects.toThrow(ActiveRunError);

    release();
    await collect(first.events);
  });

  it('refuses to start anything on a closed session', async () => {
    const { api, session } = await openApi();
    await opened?.closeSession();

    await expect(api.startReview(session)).rejects.toThrow(SessionNotOpen);
    await expect(api.startAgent(session, 'security', runOptions)).rejects.toThrow(SessionNotOpen);
    await expect(
      api.rerunAll(session, { wholePr: false, regenerateBaseMap: false }),
    ).rejects.toThrow(SessionNotOpen);
  });

  it('returns undefined for an unknown agent', async () => {
    const { api, session } = await openApi();

    expect(await api.startAgent(session, 'nope', runOptions)).toBeUndefined();
    expectTypeOf<ReviewApi['startAgent']>().returns.resolves.toExtend<
      { runs: unknown[]; events: AsyncIterable<ReviewEvent> } | undefined
    >();
  });
});

expectTypeOf<ReviewApi['startReview']>().returns.resolves.toExtend<{
  runs: { id: number }[];
  events: AsyncIterable<ReviewEvent>;
}>();
