import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { ReviewComment } from '../api';
import { type CommentFeed, commentFeed, type FeedRun } from './commentFeed';
import { useCommentFeed } from './useCommentFeed';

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

const run = (id: number, status: FeedRun['status'] = 'working'): FeedRun => ({
  id,
  agentKey: `agent-${id}`,
  status,
});

function Probe({ feed }: { feed: CommentFeed }) {
  const { comments, reviewing } = useCommentFeed(feed);
  return (
    <div>
      <output>{reviewing ? 'Reviewing' : 'Finished'}</output>
      <ul>
        {comments.map((c) => (
          <li key={c.id}>{c.title}</li>
        ))}
      </ul>
    </div>
  );
}

const counting = (feed: CommentFeed) => {
  let listening = 0;
  const counted: CommentFeed = {
    ...feed,
    subscribe(fn) {
      listening += 1;
      const stop = feed.subscribe(fn);
      return () => {
        listening -= 1;
        stop();
      };
    },
  };
  return { feed: counted, listening: () => listening };
};

describe('useCommentFeed', () => {
  it('shows a comment added to the feed after mount', () => {
    const feed = commentFeed([run(1)]);
    render(<Probe feed={feed} />);

    act(() => feed.add({ type: 'comment', comment: aComment({ title: 'Null check missing' }) }));

    expect(screen.getByRole('listitem').textContent).toBe('Null check missing');
  });

  it('stops reviewing when the last expected run ends', () => {
    const feed = commentFeed([run(1), run(2)]);
    render(<Probe feed={feed} />);

    act(() => feed.add({ type: 'agent-ended', run: run(1, 'done') }));
    expect(screen.getByRole('status').textContent).toBe('Reviewing');

    act(() => feed.add({ type: 'agent-ended', run: run(2, 'error') }));
    expect(screen.getByRole('status').textContent).toBe('Finished');
  });

  it('stops listening to the feed on unmount', () => {
    const { feed, listening } = counting(commentFeed([run(1)]));
    const { unmount } = render(<Probe feed={feed} />);
    expect(listening()).toBeGreaterThan(0);

    unmount();

    expect(listening()).toBe(0);
  });
});
