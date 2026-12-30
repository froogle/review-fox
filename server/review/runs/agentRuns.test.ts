import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentEvent, AgentHandle, AgentRunner, AgentSpec } from '../../agents/runner';
import { CARTOGRAPHER } from '../../diagram/cartographer';
import { openReviewSession, type ReviewSession } from '../../testing/reviewApi.contract.fixtures';
import { FOLLOW_UP } from '../followUp';
import { type ReviewPlan, reviewPlan } from '../plan';
import type { Pushback } from '../pushback';
import { createReviewServer } from '../reviewApi';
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
  const REVIEWER_AND_MAP_KEYS = [...REVIEWER_KEYS, CARTOGRAPHER.key];

  const agentKeys = (started: { agentKey: string }[]) => started.map((run) => run.agentKey);

  const mapOnRequestRuns = (planFor = () => Promise.resolve(plan)) =>
    new AgentRuns({
      ...opened.options,
      runner: fakeRunner('default'),
      names: (key) => key,
      planFor,
      mapOnRequest: true,
    });

  const mapOnRequestReviews = () =>
    createReviewServer({
      ...opened.options,
      runner: fakeRunner('default'),
      reviewOnOpen: false,
      mapOnRequest: true,
    }).reviews;

  function storeCartographerRun(status: 'done' | 'error') {
    opened.options.db
      .prepare(
        `INSERT INTO agent_runs (session_id, agent_key, model, status, started_at) VALUES (?, 'cartographer', 'sonnet', ?, '2026-12-01')`,
      )
      .run(opened.session.id, status);
  }

  it('starts the Cartographer with the reviewers unless told to wait for a request', () => {
    const started = runs.startReview(plan);

    expect(agentKeys(started)).toEqual(REVIEWER_AND_MAP_KEYS);
  });

  it('starts the reviewers and the follow-up, but not the Cartographer', async () => {
    plan.pushback = () => Promise.resolve({ threads: [pushback] });
    runs = mapOnRequestRuns();

    runs.startReview(plan);

    await vi.waitFor(() =>
      expect(agentKeys(runs.latest(opened.session.id))).toEqual([...REVIEWER_KEYS, FOLLOW_UP.key]),
    );
  });

  it('leaves the Cartographer out of the review that starts when a session opens', async () => {
    runs = mapOnRequestRuns();

    await runs.reviewOnOpen(opened.session);

    expect(agentKeys(runs.latest(opened.session.id))).toEqual(REVIEWER_KEYS);
  });

  it.each(['done', 'error'] as const)(
    'starts the Cartographer again when its earlier run ended as %s',
    (status) => {
      storeCartographerRun(status);
      runs = mapOnRequestRuns();

      const started = runs.startReview(plan);

      expect(agentKeys(started)).toEqual(REVIEWER_AND_MAP_KEYS);
    },
  );

  it('stores no failed Cartographer run when the review cannot be planned', async () => {
    runs = mapOnRequestRuns(() => Promise.reject(new Error('no plan')));

    await runs.reviewOnOpen(opened.session);

    expect(agentKeys(runs.latest(opened.session.id))).toEqual(REVIEWER_KEYS);
  });

  it('stores a failed Cartographer run when the review cannot be planned but it ran before', async () => {
    storeCartographerRun('done');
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

  it('starts the Cartographer when it is asked for by key', async () => {
    const started = await mapOnRequestReviews().startAgent(opened.session, CARTOGRAPHER.key, {
      extraInstructions: null,
      regenerateBaseMap: false,
    });

    expect(agentKeys(started?.runs ?? [])).toEqual([CARTOGRAPHER.key]);
  });

  it('leaves the Cartographer out of a full re-run', async () => {
    const { runs: started } = await mapOnRequestReviews().rerunAll(opened.session, {
      wholePr: false,
      regenerateBaseMap: false,
    });

    expect(agentKeys(started)).toEqual(REVIEWER_KEYS);
  });

  it('re-runs the Cartographer with the rest once the session has a run of it', async () => {
    storeCartographerRun('done');

    const { runs: started } = await mapOnRequestReviews().rerunAll(opened.session, {
      wholePr: false,
      regenerateBaseMap: false,
    });

    expect(agentKeys(started)).toEqual(REVIEWER_AND_MAP_KEYS);
  });
});
