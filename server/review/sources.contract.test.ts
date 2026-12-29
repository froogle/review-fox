import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { collect } from '../testing/fixtures';
import { openReviewSession, type ReviewSession } from '../testing/reviewApi.contract.fixtures';
import * as reviewApi from './api';
import {
  type AgentEvent,
  type AgentHandle,
  type AgentInput,
  type AgentRunner,
  type AgentSpec,
  type ChooseReviewers,
  type ChooseRules,
  createReviewApi,
  type ReviewApiOptions,
  type Reviewer,
  type ReviewerRules,
  ReviewersError,
  type Rule,
  type Session,
} from './api';

let opened: ReviewSession | undefined;

afterEach(async () => {
  await opened?.close();
  opened = undefined;
});

interface Call {
  key: string;
  systemPrompt: string;
  prompt: string;
}

function recordingRunner(findings: Record<string, string[]>) {
  const calls: Call[] = [];
  const runner: AgentRunner = {
    provider: 'sources-provider',
    start<T>(spec: AgentSpec<T>, input: AgentInput): AgentHandle<T> {
      calls.push({ key: spec.key, systemPrompt: spec.systemPrompt, prompt: input.prompt });
      async function* events(): AsyncGenerator<AgentEvent<T>> {
        yield { type: 'status', status: 'working' };
        const read = spec.readOutput({
          summary: 'S.',
          findings: (findings[spec.key] ?? []).map((title) => ({
            severity: 'major',
            file: 'feature.ts',
            line: 1,
            title,
            body: `${title}: details.`,
          })),
          rulesUsed: [],
        });
        if ('problem' in read) {
          yield { type: 'status', status: 'error', error: read.problem };
          return;
        }
        yield {
          type: 'result',
          output: read.output,
          usage: {
            inputTokens: 0,
            freshInputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 0,
            numTurns: 0,
            costUsd: null,
          },
          model: 'sources-model',
        };
        yield { type: 'status', status: 'done' };
      }
      return { events: events() };
    },
    cancel: () => {},
  };
  return { runner, calls };
}

async function openApi({
  findings = {},
  ...sources
}: { reviewers?: ChooseReviewers; rules?: ChooseRules; findings?: Record<string, string[]> } = {}) {
  opened = await openReviewSession();
  const { runner, calls } = recordingRunner(findings);
  const api = createReviewApi({ ...opened.options, runner, ...sources });
  return { api, calls, session: opened.session };
}

async function reviewWith(sources: { reviewers?: ChooseReviewers; rules?: ChooseRules }) {
  const { api, calls, session } = await openApi(sources);
  const handle = await api.startReview(session);
  await collect(handle.events);
  const runOf = (key: string) => api.latest(session.id).find((r) => r.agentKey === key);
  const promptOf = (key: string) => calls.find((c) => c.key === key)?.prompt ?? '';
  return { handle, calls, runOf, promptOf };
}

const PRIVACY: Reviewer = {
  kind: 'reviewer',
  key: 'privacy',
  name: 'Privacy',
  model: 'sonnet',
  guidance: 'You are the Privacy reviewer. Look for personal data that leaks.',
};

const PRIVACY_RULE: Rule = {
  name: 'privacy-checklist.md',
  source: 'project',
  tier: 'pr-review',
  content: 'Never log an email address.',
};

const failingRules: ChooseRules = () => {
  throw new Error('Rules unavailable');
};

const DROPPED_RULE = 'default/security/injection.md';

const keys = (runs: { agentKey: string }[]) => runs.map((r) => r.agentKey);
const sentNames = (run: { rulesSent: { name: string }[] } | undefined) =>
  run?.rulesSent.map((r) => r.name) ?? [];

describe('rule and reviewer sources', () => {
  it('exports the error and the option types', () => {
    expect(Object.keys(reviewApi)).toContain('ReviewersError');
    expectTypeOf<Parameters<ChooseReviewers>>().toExtend<[Reviewer[], { session: Session }]>();
    expectTypeOf<ReturnType<ChooseReviewers>>().toExtend<Reviewer[] | Promise<Reviewer[]>>();
    expectTypeOf<Parameters<ChooseRules>>().toExtend<
      [ReviewerRules, { agentKey: string; session: Session }]
    >();
    expectTypeOf<ReturnType<ChooseRules>>().toExtend<ReviewerRules | Promise<ReviewerRules>>();
    expectTypeOf<ReviewApiOptions>().toExtend<{
      reviewers?: ChooseReviewers;
      rules?: ChooseRules;
    }>();
  });

  it('starts the four shipped reviewers and the Cartographer when given no options', async () => {
    const { handle } = await reviewWith({});

    expect(keys(handle.runs)).toEqual([
      'security',
      'performance',
      'standards',
      'domain',
      'cartographer',
    ]);
  });

  it('starts no run for a dropped reviewer', async () => {
    const { handle, calls } = await reviewWith({
      reviewers: (shipped) => shipped.filter((r) => r.key !== 'security'),
    });

    expect(keys(handle.runs)).toEqual(['performance', 'standards', 'domain', 'cartographer']);
    expect(calls.map((c) => c.key)).not.toContain('security');
  });

  it('starts an added reviewer on its own', async () => {
    const { api, session } = await openApi({ reviewers: (shipped) => [...shipped, PRIVACY] });

    const handle = await api.startAgent(session, 'privacy', {
      extraInstructions: null,
      regenerateBaseMap: false,
    });
    if (!handle) throw new Error('privacy not started');
    await collect(handle.events);

    expect(keys(handle.runs)).toEqual(['privacy']);
  });

  it('runs an added reviewer with its guidance and yields its findings as comments', async () => {
    const { api, calls, session } = await openApi({
      reviewers: (shipped) => [...shipped, PRIVACY],
      findings: { privacy: ['Email logged'] },
    });

    const handle = await api.startReview(session);
    const run = handle.runs.find((r) => r.agentKey === 'privacy');
    const events = await collect(handle.events);

    expect(calls.find((c) => c.key === 'privacy')?.systemPrompt).toContain(PRIVACY.guidance);
    expect(
      events
        .filter((e) => e.type === 'comment' && e.comment.runId === run?.id)
        .map((e) => (e.type === 'comment' ? e.comment.title : '')),
    ).toEqual(['Email logged']);
  });

  it('runs a caller reviewer that replaces a shipped one of the same key', async () => {
    const mine: Reviewer = { ...PRIVACY, key: 'security', name: 'Security', guidance: 'Our own.' };

    const { handle, calls } = await reviewWith({
      reviewers: (shipped) => [...shipped.filter((r) => r.key !== mine.key), mine],
    });

    expect(keys(handle.runs).filter((k) => k === 'security')).toHaveLength(1);
    expect(calls.find((c) => c.key === 'security')?.systemPrompt).toContain('Our own.');
  });

  it('leaves a dropped rule out of the prompt and the rules sent', async () => {
    const { runOf, promptOf } = await reviewWith({
      rules: (shipped) => ({
        ...shipped,
        rules: shipped.rules.filter((r) => r.name !== DROPPED_RULE),
      }),
    });

    expect(promptOf('security')).not.toContain(`name="${DROPPED_RULE}"`);
    expect(promptOf('security')).toContain('name="default/security/secrets-and-crypto.md"');
    expect(sentNames(runOf('security'))).not.toContain(DROPPED_RULE);
    expect(sentNames(runOf('security'))).toContain('default/security/secrets-and-crypto.md');
  });

  it('puts an added rule in the prompt and the rules sent', async () => {
    const { runOf, promptOf } = await reviewWith({
      rules: (shipped) => ({ ...shipped, rules: [...shipped.rules, PRIVACY_RULE] }),
    });

    expect(promptOf('security')).toContain(PRIVACY_RULE.content);
    expect(sentNames(runOf('security'))).toContain(PRIVACY_RULE.name);
  });

  it('sends only the rules that replace all of them', async () => {
    const { runOf, promptOf } = await reviewWith({
      rules: () => ({ rules: [PRIVACY_RULE], missing: null, skipped: [] }),
    });

    expect(promptOf('security')).toContain(PRIVACY_RULE.content);
    expect(promptOf('security')).not.toContain('default/security/');
    expect(sentNames(runOf('security'))).toEqual([PRIVACY_RULE.name]);
  });

  it('runs domain once it is given rules and nothing missing', async () => {
    const { runOf, calls } = await reviewWith({
      rules: (shipped, { agentKey }) =>
        agentKey === 'domain' ? { rules: [PRIVACY_RULE], missing: null, skipped: [] } : shipped,
    });

    expect(calls.map((c) => c.key)).toContain('domain');
    expect(runOf('domain')?.verdict).not.toBe('no-rules');
  });

  it('uses the options for a review on open', async () => {
    const { api, session } = await openApi({
      reviewers: (shipped) => [...shipped.filter((r) => r.key !== 'security'), PRIVACY],
      rules: (shipped) => ({ ...shipped, rules: [...shipped.rules, PRIVACY_RULE] }),
    });

    await api.reviewOnOpen(session);
    await vi.waitFor(() => expect(api.running(session.id)).toBe(false));

    const runs = api.latest(session.id);
    expect(keys(runs)).toContain('privacy');
    expect(keys(runs)).not.toContain('security');
    expect(sentNames(runs.find((r) => r.agentKey === 'privacy'))).toContain(PRIVACY_RULE.name);
  });

  it('ends every run in error, and starts no follow-up, when rules throws', async () => {
    const { api, session } = await openApi({ rules: failingRules });

    const handle = await api.startReview(session);
    await collect(handle.events);

    const shipped = ['security', 'performance', 'standards', 'domain', 'cartographer'];
    expect(keys(handle.runs)).toEqual(shipped);
    const runs = api.latest(session.id);
    expect(keys(runs)).not.toContain('follow-up');
    for (const key of shipped) {
      const run = runs.find((r) => r.agentKey === key);
      expect(run?.status).toBe('error');
      expect(run?.error).toContain('Rules unavailable');
    }
  });

  it('builds the setup and the diff size when rules throws', async () => {
    const { api, session } = await openApi({ rules: failingRules });

    await expect(api.setup(session)).resolves.toBeDefined();
    await expect(api.diffSize(session)).resolves.toBeDefined();
  });

  it.each<[string, Reviewer]>([
    ['is not a valid key', { ...PRIVACY, key: 'Bad Key' }],
    ['is already a shipped key', { ...PRIVACY, key: 'security' }],
  ])('rejects a start with ReviewersError when an added reviewer %s', async (_, added) => {
    const { api, session } = await openApi({ reviewers: (shipped) => [...shipped, added] });

    await expect(api.startReview(session)).rejects.toThrow(ReviewersError);
  });
});
