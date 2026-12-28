import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { ReviewComment } from '../api';
import { aFeedRun, aReviewComment } from '../testing/builders';
import { commentFeed } from './commentFeed';
import { useCommentFeed } from './useCommentFeed';

const comment = (over: Partial<ReviewComment> = {}) => ({
  type: 'comment' as const,
  comment: aReviewComment(over),
});

const ended = (id: number) => ({
  type: 'agent-ended' as const,
  run: aFeedRun({ id, status: 'done' }),
});

const failedRun = (id: number, agentKey: string) => ({
  type: 'agent-ended' as const,
  run: aFeedRun({ id, agentKey, status: 'error' }),
});

const failedKeys = (feed: ReturnType<typeof commentFeed>) => feed.failed().map((r) => r.agentKey);

const ids = (feed: ReturnType<typeof commentFeed>) => feed.comments().map((c) => c.id);

describe('commentFeed', () => {
  it('lists comments worst severity first, then by file, line and id', () => {
    const feed = commentFeed([]);
    feed.add(comment({ id: 1, severity: 'nit', file: 'a.ts', line: 1 }));
    feed.add(comment({ id: 2, severity: 'minor', file: 'b.ts', line: 5 }));
    feed.add(comment({ id: 3, severity: 'blocker', file: 'z.ts', line: 9 }));
    feed.add(comment({ id: 9, severity: 'minor', file: 'a.ts', line: 7 }));
    feed.add(comment({ id: 4, severity: 'minor', file: 'a.ts', line: 7 }));
    feed.add(comment({ id: 5, severity: 'minor', file: 'b.ts', line: 2 }));
    feed.add(comment({ id: 6, severity: 'major', file: 'a.ts', line: 1 }));

    expect(ids(feed)).toStrictEqual([3, 6, 4, 9, 5, 2, 1]);
  });

  it('de-duplicates by id: a comment with a known id replaces the earlier one', () => {
    const feed = commentFeed([]);
    feed.add(comment({ id: 1, title: 'First', body: 'First' }));
    feed.add(comment({ id: 2 }));
    feed.add(comment({ id: 1, title: 'Second', body: 'Second' }));

    expect(feed.comments().map((c) => [c.id, c.title])).toStrictEqual([
      [1, 'Second'],
      [2, 'Null check missing'],
    ]);
  });

  it('counts a run that is already done or failed at creation as ended', () => {
    expect(
      commentFeed([
        aFeedRun({ id: 1, status: 'done' }),
        aFeedRun({ id: 2, status: 'error' }),
      ]).reviewing(),
    ).toBe(false);
    expect(
      commentFeed([
        aFeedRun({ id: 1, status: 'done' }),
        aFeedRun({ id: 2, status: 'queued' }),
      ]).reviewing(),
    ).toBe(true);
  });

  it('ignores the end of a run it was not expecting', () => {
    const feed = commentFeed([aFeedRun({ id: 1 })]);
    feed.add(ended(7));
    feed.add(failedRun(8, 'security'));

    expect(feed.reviewing()).toBe(true);
    expect(feed.failed()).toStrictEqual([]);
  });

  it('keeps the expected runs that end in error, in the order they failed', () => {
    const feed = commentFeed([
      aFeedRun({ id: 1, agentKey: 'security' }),
      aFeedRun({ id: 2, agentKey: 'correctness' }),
      aFeedRun({ id: 3, agentKey: 'style' }),
    ]);
    feed.add(failedRun(2, 'correctness'));
    feed.add(ended(3));
    feed.add(failedRun(1, 'security'));

    expect(failedKeys(feed)).toStrictEqual(['correctness', 'security']);
  });

  it('counts a run that has already failed at creation as failed', () => {
    const feed = commentFeed([
      aFeedRun({ id: 1, agentKey: 'security', status: 'error' }),
      aFeedRun({ id: 2, agentKey: 'style', status: 'done' }),
    ]);

    expect(failedKeys(feed)).toStrictEqual(['security']);
  });

  it('gives the failed runs to useCommentFeed as they fail', () => {
    const feed = commentFeed([aFeedRun({ id: 1, agentKey: 'security' })]);
    const { result } = renderHook(() => useCommentFeed(feed));
    expect(result.current.failed).toStrictEqual([]);

    act(() => feed.add(failedRun(1, 'security')));

    expect(result.current.failed.map((r) => r.agentKey)).toStrictEqual(['security']);
  });

  it('is not reviewing when empty with no runs', () => {
    const feed = commentFeed([]);

    expect(feed.reviewing()).toBe(false);
    expect(feed.comments()).toStrictEqual([]);
  });

  it('tells subscribers of every add, and stops after they unsubscribe', () => {
    const feed = commentFeed([aFeedRun({ id: 1 })]);
    const heard = vi.fn();
    const unsubscribe = feed.subscribe(heard);

    feed.add(comment({ id: 1 }));
    feed.add(ended(1));
    expect(heard).toHaveBeenCalledTimes(2);

    unsubscribe();
    feed.add(comment({ id: 2 }));
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
