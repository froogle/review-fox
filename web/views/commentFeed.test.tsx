import { describe, expect, it, vi } from 'vitest';

import type { ReviewComment } from '../api';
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
      [2, 'A title'],
    ]);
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
});
