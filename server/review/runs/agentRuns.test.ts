import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentEvent, AgentHandle, AgentRunner, AgentSpec } from '../../agents/runner';
import { CARTOGRAPHER } from '../../diagram/cartographer';
import { openReviewSession, type ReviewSession } from '../../testing/reviewApi.contract.fixtures';
import { FOLLOW_UP } from '../followUp';
import { type ReviewPlan, reviewPlan } from '../plan';
import type { Pushback } from '../pushback';
import { AgentRuns } from './agentRuns';
import { NO_USAGE } from './runDriver';

function fakeRunner(provider: string): AgentRunner {
  return {
    provider,
    start<T>(spec: AgentSpec<T>): AgentHandle<T> {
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
let other: AgentRunner;
let runs: AgentRuns;
let plan: ReviewPlan;

beforeEach(async () => {
  opened = await openReviewSession();
  other = fakeRunner('other');
  plan = await reviewPlan(opened.options, opened.session);
  runs = new AgentRuns({
    ...opened.options,
    runner: fakeRunner('default'),
    names: (key) => key,
    planFor: () => Promise.resolve(plan),
    mapOnRequest: false,
  });
});

afterEach(async () => {
  await vi.waitFor(() => {
    if (runs.running(opened.session.id)) throw new Error('agents still running');
  });
  runs.stopAll();
  await opened.close();
});

describe('AgentRuns runs a review on the runner it is given', () => {
  it("starts every agent of a review, follow-up included, on the review's runner", async () => {
    plan.pushback = () => Promise.resolve({ threads: [pushback] });

    runs.startReview(plan, other);

    await vi.waitFor(() =>
      expect(
        runs.latest(opened.session.id).find((r) => r.agentKey === FOLLOW_UP.key),
      ).toMatchObject({ provider: 'other' }),
    );
  });
});

describe('A review leaves the map out when it is drawn on request', () => {
  const REVIEWER_KEYS = ['security', 'performance', 'standards', 'domain'];

  const agentKeys = (started: { agentKey: string }[]) => started.map((run) => run.agentKey);

  const mapOnRequestRuns = (planFor = () => Promise.resolve(plan)) =>
    new AgentRuns({
      ...opened.options,
      runner: fakeRunner('default'),
      names: (key) => key,
      planFor,
      mapOnRequest: true,
    });

  function storeCartographerRun() {
    opened.options.db
      .prepare(
        `INSERT INTO agent_runs (session_id, agent_key, model, status, started_at) VALUES (?, 'cartographer', 'sonnet', 'done', '2026-12-01')`,
      )
      .run(opened.session.id);
  }

  it('starts the reviewers and the follow-up, but not the Cartographer', async () => {
    plan.pushback = () => Promise.resolve({ threads: [pushback] });
    runs = mapOnRequestRuns();

    runs.startReview(plan);

    await vi.waitFor(() =>
      expect(agentKeys(runs.latest(opened.session.id))).toEqual([...REVIEWER_KEYS, FOLLOW_UP.key]),
    );
  });

  it('stores no failed Cartographer run when the review cannot be planned', async () => {
    runs = mapOnRequestRuns(() => Promise.reject(new Error('no plan')));

    await runs.reviewOnOpen(opened.session);

    expect(agentKeys(runs.latest(opened.session.id))).toEqual(REVIEWER_KEYS);
  });

  it('stores a failed Cartographer run when the review cannot be planned but it ran before', async () => {
    storeCartographerRun();
    runs = mapOnRequestRuns(() => Promise.reject(new Error('no plan')));

    await runs.reviewOnOpen(opened.session);

    const cartographer = runs
      .latest(opened.session.id)
      .find((run) => run.agentKey === CARTOGRAPHER.key);
    expect(cartographer).toMatchObject({
      status: 'error',
      error: 'Could not start the review: no plan',
    });
  });
});
