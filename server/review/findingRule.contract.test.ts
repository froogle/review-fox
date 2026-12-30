import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';

import { collect } from '../testing/fixtures';
import { openReviewSession, type ReviewSession } from '../testing/reviewApi.contract.fixtures';
import {
  type AgentEvent,
  type AgentHandle,
  type AgentInput,
  type AgentRunner,
  type AgentSpec,
  type ChooseRules,
  createReviewApi,
  type ReviewEvent,
  type Rule,
} from './api';

let opened: ReviewSession | undefined;

afterEach(async () => {
  await opened?.close();
  opened = undefined;
});

interface CitedRule {
  name: string;
  source: string;
}

function ruleCitingRunner(cited: CitedRule): AgentRunner {
  return {
    provider: 'rule-provider',
    start<T>(spec: AgentSpec<T>, _input: AgentInput): AgentHandle<T> {
      async function* events(): AsyncGenerator<AgentEvent<T>> {
        yield { type: 'status', status: 'working' };
        const read = spec.readOutput({
          summary: 'S.',
          findings:
            spec.key === 'security'
              ? [
                  {
                    severity: 'major',
                    file: 'feature.ts',
                    line: 1,
                    title: 'Rule broken',
                    body: 'Rule broken: details.',
                    rule: cited,
                  },
                ]
              : [],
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
          model: 'rule-model',
        };
        yield { type: 'status', status: 'done' };
      }
      return { events: events() };
    },
    cancel: () => {},
  };
}

const PRIVACY_RULE: Rule = {
  name: 'privacy-checklist.md',
  source: 'project',
  tier: 'pr-review',
  content: 'Never log an email address.',
};

async function securityComment(cited: CitedRule, rules?: ChooseRules) {
  opened = await openReviewSession();
  const api = createReviewApi({
    ...opened.options,
    runner: ruleCitingRunner(cited),
    ...(rules && { rules }),
  });
  const handle = await api.startReview(opened.session);
  const run = handle.runs.find((r) => r.agentKey === 'security');
  const events = await collect(handle.events);
  const comments = events.flatMap((e) =>
    e.type === 'comment' && e.comment.runId === run?.id ? [e.comment] : [],
  );
  expect(comments).toHaveLength(1);
  return comments[0];
}

describe('the rule on a review comment', () => {
  it('carries a rule the reviewer was given', async () => {
    const given = { name: 'default/security/injection.md', source: 'default' };

    const comment = await securityComment(given);

    expect(comment?.rule).toEqual(given);
  });

  it("carries a caller's own rule added through the rules option", async () => {
    const comment = await securityComment(
      { name: PRIVACY_RULE.name, source: PRIVACY_RULE.source },
      (shipped) => ({ ...shipped, rules: [...shipped.rules, PRIVACY_RULE] }),
    );

    expect(comment?.rule).toEqual({ name: 'privacy-checklist.md', source: 'project' });
  });

  it('has no rule at all when the reviewer names one it was not given', async () => {
    const comment = await securityComment({ name: 'made-up-rule.md', source: 'project' });

    expect(comment).not.toHaveProperty('rule');
  });

  it('types the rule as optional, by name and source', () => {
    expectTypeOf<Extract<ReviewEvent, { type: 'comment' }>['comment']>().toExtend<{
      rule?: { name: string; source: string };
    }>();
  });
});
