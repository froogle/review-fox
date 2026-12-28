import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentEvent, AgentHandle, AgentRunner, AgentSpec } from '../../agents/runner';
import { openReviewSession, type ReviewSession } from '../../testing/reviewApi.contract.fixtures';
import { FOLLOW_UP } from '../followUp';
import { type ReviewPlan, reviewPlan } from '../plan';
import type { Pushback } from '../pushback';
import { AgentRuns } from './agentRuns';
import { NO_USAGE } from './runDriver';

interface FakeRunner extends AgentRunner {
  started: string[];
}

function fakeRunner(provider: string): FakeRunner {
  const started: string[] = [];
  return {
    provider,
    started,
    start<T>(spec: AgentSpec<T>): AgentHandle<T> {
      started.push(spec.key);
      async function* events(): AsyncGenerator<AgentEvent<T>> {
        await Promise.resolve();
        const read = spec.readOutput({ summary: '', findings: [], rulesUsed: [] });
        if ('problem' in read) {
          yield { type: 'status', status: 'error', error: read.problem };
          return;
        }
        yield { type: 'result', output: read.output, usage: NO_USAGE, model: null };
        yield { type: 'status', status: 'done' };
      }
      return { events: events() };
    },
    cancel: () => {},
  };
}

const pushback: Pushback = {
  thread: {
    id: '1',
    nodeId: 'T1',
    resolved: false,
    fileLevel: false,
    path: 'feature.ts',
    line: 1,
    startLine: null,
    side: 'RIGHT',
    outdated: false,
    comments: [],
  },
  reply: { id: '2', author: 'bob', body: 'No.', createdAt: '2026-12-01', url: '' },
};

let opened: ReviewSession;
let byDefault: FakeRunner;
let other: FakeRunner;
let runs: AgentRuns;
let plan: ReviewPlan;

beforeEach(async () => {
  opened = await openReviewSession();
  byDefault = fakeRunner('default');
  other = fakeRunner('other');
  runs = new AgentRuns({ ...opened.options, runner: byDefault, names: (key) => key });
  plan = await reviewPlan(opened.options, opened.session);
});

afterEach(async () => {
  await vi.waitFor(() => {
    if (runs.running(opened.session.id)) throw new Error('agents still running');
  });
  runs.stopAll();
  await opened.close();
});

describe('AgentRuns runs a review on the runner it is given', () => {
  it('starts an agent on the given runner and stores its provider', async () => {
    const security = plan.agent('security');
    if (!security) throw new Error('no security agent');

    const run = runs.start(plan, security, { runner: other });
    await vi.waitFor(() => expect(other.started).toContain('security'));

    expect(run.provider).toBe('other');
    expect(byDefault.started).toEqual([]);
  });

  it('starts an agent on the default runner when given none', () => {
    const security = plan.agent('security');
    if (!security) throw new Error('no security agent');

    expect(runs.start(plan, security).provider).toBe('default');
  });

  it("starts every agent of a review, follow-up included, on the review's runner", async () => {
    plan.pushback = () => Promise.resolve({ threads: [pushback] });

    const started = runs.startReview(plan, other);

    expect(started.length).toBeGreaterThan(0);
    expect(started.map((r) => r.provider)).toEqual(started.map(() => 'other'));
    await vi.waitFor(() =>
      expect(
        runs.latest(opened.session.id).find((r) => r.agentKey === FOLLOW_UP.key),
      ).toMatchObject({ provider: 'other' }),
    );
  });

  it("starts the follow-up agent on the review's runner", async () => {
    plan.pushback = () => Promise.resolve({ threads: [pushback] });

    await runs.startFollowUp(plan, other);

    expect(runs.latest(opened.session.id).find((r) => r.agentKey === FOLLOW_UP.key)).toMatchObject({
      provider: 'other',
    });
  });
});
