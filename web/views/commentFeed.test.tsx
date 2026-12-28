import { describe, expect, it, vi } from 'vitest';

import type { ReviewComment, ReviewStreamEvent } from '../api';
import { aRun } from '../testing/builders';
import { commentFeed, type FeedRun } from './commentFeed';

const aComment = (over: Partial<ReviewComment> = {}): ReviewComment => ({
  id: 1,
  runId: 1,
  agent: { key: 'security', name: 'Security' },
  file: 'src/app.ts',
  line: 10,
  endLine: null,
  severity: 'minor',
  title: 'A title',
  body: 'A title\n\nThe body.',
  suggestedFix: null,
  duplicate: false,
  source: { provider: 'claude', model: null, rules: [], runTokens: 'unknown' },
  ...over,
});

const comment = (over: Partial<ReviewComment> = {}) => ({
  type: 'comment' as const,
  comment: aComment(over),
});

const run = (id: number, status: FeedRun['status'] = 'working'): FeedRun => ({
  id,
  agentKey: `agent-${id}`,
  status,
});

const ended = (id: number) => ({ type: 'agent-ended' as const, run: run(id, 'done') });

const ids = (feed: ReturnType<typeof commentFeed>) => feed.comments().map((c) => c.id);

describe('commentFeed', () => {
  it('lists comments worst severity first, then by file, line and id', () => {
    const feed = commentFeed([]);
    feed.add(comment({ id: 1, severity: 'nit', file: 'a.ts', line: 1 }));
    feed.add(comment({ id: 2, severity: 'minor', file: 'b.ts', line: 5 }));
    feed.add(comment({ id: 3, severity: 'blocker', file: 'z.ts', line: 9 }));
    feed.add(comment({ id: 4, severity: 'minor', file: 'a.ts', line: 7 }));
    feed.add(comment({ id: 5, severity: 'minor', file: 'b.ts', line: 2 }));
    feed.add(comment({ id: 6, severity: 'major', file: 'a.ts', line: 1 }));

    expect(ids(feed)).toStrictEqual([3, 6, 4, 5, 2, 1]);
  });

  it('orders two comments on the same file and line by id', () => {
    const feed = commentFeed([]);
    feed.add(comment({ id: 9, file: 'a.ts', line: 3 }));
    feed.add(comment({ id: 4, file: 'a.ts', line: 3 }));

    expect(ids(feed)).toStrictEqual([4, 9]);
  });

  it('keeps a comment with no end line', () => {
    const feed = commentFeed([]);
    feed.add(comment({ id: 1, endLine: null }));

    expect(feed.comments()).toStrictEqual([aComment({ id: 1, endLine: null })]);
  });

  it('de-duplicates by id: a comment with a known id replaces the earlier one', () => {
    const feed = commentFeed([]);
    feed.add(comment({ id: 1, title: 'First', body: 'First' }));
    feed.add(comment({ id: 2 }));
    feed.add(comment({ id: 1, title: 'Second', body: 'Second' }));

    expect(feed.comments().map((c) => [c.id, c.title])).toStrictEqual([
      [1, 'Second'],
      [2, 'A title'],
    ]);
  });

  it('is reviewing until every expected run has ended', () => {
    const feed = commentFeed([run(1), run(2)]);
    expect(feed.reviewing()).toBe(true);

    feed.add(ended(1));
    expect(feed.reviewing()).toBe(true);

    feed.add(ended(2));
    expect(feed.reviewing()).toBe(false);
  });

  it('counts a run that is already done or failed at creation as ended', () => {
    expect(commentFeed([run(1, 'done'), run(2, 'error')]).reviewing()).toBe(false);
    expect(commentFeed([run(1, 'done'), run(2, 'queued')]).reviewing()).toBe(true);
  });

  it('ignores the end of a run it was not expecting', () => {
    const feed = commentFeed([run(1)]);
    feed.add(ended(7));

    expect(feed.reviewing()).toBe(true);
  });

  it('is not reviewing when empty with no runs', () => {
    const feed = commentFeed([]);

    expect(feed.reviewing()).toBe(false);
    expect(feed.comments()).toStrictEqual([]);
  });

  it('takes the review stream’s own events, full runs included', () => {
    const feed = commentFeed([aRun({ id: 3, status: 'working' })]);
    const stream: ReviewStreamEvent[] = [
      { type: 'comment', comment: aComment({ id: 8 }) },
      { type: 'agent-ended', run: aRun({ id: 3, status: 'done' }) },
    ];
    for (const event of stream) feed.add(event);

    expect(ids(feed)).toStrictEqual([8]);
    expect(feed.reviewing()).toBe(false);
  });

  it('tells subscribers of every add, and stops after they unsubscribe', () => {
    const feed = commentFeed([run(1)]);
    const heard = vi.fn();
    const unsubscribe = feed.subscribe(heard);

    feed.add(comment({ id: 1 }));
    feed.add(ended(1));
    expect(heard).toHaveBeenCalledTimes(2);

    unsubscribe();
    feed.add(comment({ id: 2 }));
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('returns the same array between adds, and a new one after an add', () => {
    const feed = commentFeed([]);
    feed.add(comment({ id: 1 }));
    const before = feed.comments();

    expect(feed.comments()).toBe(before);

    feed.add(comment({ id: 2 }));
    expect(feed.comments()).not.toBe(before);
  });
});
