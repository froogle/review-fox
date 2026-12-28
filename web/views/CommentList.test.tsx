import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { ReviewComment } from '../api';
import { type CommentFeed, commentFeed, type FeedRun } from './commentFeed';
import { CommentList } from './CommentList';

const aComment = (over: Partial<ReviewComment> = {}): ReviewComment => ({
  id: 1,
  runId: 1,
  agent: { key: 'security', name: 'Security' },
  file: 'src/app.ts',
  line: 10,
  endLine: null,
  severity: 'major',
  title: 'Null check missing',
  body: '**Null check missing**\n\nThe value can be null here.',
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

const fed = (comments: ReviewComment[], runs: FeedRun[] = []): CommentFeed => {
  const feed = commentFeed(runs);
  for (const comment of comments) feed.add({ type: 'comment', comment });
  return feed;
};

const cardOf = (title: string): HTMLElement => {
  const card = screen.getByRole('heading', { name: title }).closest('li');
  if (!card) throw new Error(`no card for ${title}`);
  return card;
};

describe('CommentList', () => {
  it('shows a comment’s title once, its place, severity, agent and body', () => {
    render(<CommentList feed={fed([aComment()])} />);

    expect(screen.getAllByText('Null check missing')).toHaveLength(1);
    const card = cardOf('Null check missing');
    expect(within(card).getByRole('button', { name: 'Go to src/app.ts:10' })).toBeTruthy();
    expect(within(card).getByText('major')).toBeTruthy();
    expect(within(card).getByText('Security')).toBeTruthy();
    expect(within(card).getByText('The value can be null here.')).toBeTruthy();
  });

  it('shows a line range when the comment ends on a later line', () => {
    render(<CommentList feed={fed([aComment({ line: 10, endLine: 14 })])} />);

    expect(screen.getByRole('button', { name: 'Go to src/app.ts:10–14' })).toBeTruthy();
  });

  it('shows a comment added after mount', () => {
    const feed = fed([], [run(1)]);
    render(<CommentList feed={feed} />);

    act(() => feed.add({ type: 'comment', comment: aComment() }));

    expect(screen.getByRole('heading', { name: 'Null check missing' })).toBeTruthy();
  });

  it('puts repeats of earlier comments in a closed fold, not the list', () => {
    render(
      <CommentList
        feed={fed([
          aComment({ id: 1 }),
          aComment({ id: 2, duplicate: true, body: '**Repeat one**\n\nAgain.' }),
          aComment({ id: 3, duplicate: true, body: '**Repeat two**\n\nAgain.' }),
        ])}
      />,
    );

    const fold = screen.getByText('2 repeats of earlier comments').closest('details');
    expect(fold?.open).toBe(false);
    expect(cardOf('Repeat one').closest('details')).toBe(fold);
    expect(cardOf('Repeat two').closest('details')).toBe(fold);
    expect(cardOf('Null check missing').closest('details')).toBeNull();
  });

  it('hands the comment to onOpenLocation when its place is clicked', async () => {
    const comment = aComment();
    const onOpenLocation = vi.fn();
    render(<CommentList feed={fed([comment])} onOpenLocation={onOpenLocation} />);

    await userEvent.click(screen.getByRole('button', { name: 'Go to src/app.ts:10' }));

    expect(onOpenLocation).toHaveBeenCalledExactlyOnceWith(comment);
  });

  it('disables the place button when there is no onOpenLocation', () => {
    render(<CommentList feed={fed([aComment()])} />);

    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Go to src/app.ts:10' }).disabled,
    ).toBe(true);
  });

  it('says it is reviewing until every expected run ends, then that there are no comments', () => {
    const feed = fed([], [run(1), run(2)]);
    render(<CommentList feed={feed} />);

    act(() => feed.add({ type: 'agent-ended', run: run(1, 'done') }));
    expect(screen.getByText('Reviewing…')).toBeTruthy();
    expect(screen.queryByText('No comments yet')).toBeNull();

    act(() => feed.add({ type: 'agent-ended', run: run(2, 'done') }));
    expect(screen.getByText('No comments yet')).toBeTruthy();
    expect(screen.queryByText('Reviewing…')).toBeNull();
  });

  it('shows the first line once when the body has no title line', () => {
    render(<CommentList feed={fed([aComment({ body: 'Only a plain line.' })])} />);

    expect(screen.getAllByText('Only a plain line.')).toHaveLength(1);
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('shows the suggested fix as code when there is one', () => {
    render(<CommentList feed={fed([aComment({ suggestedFix: 'value ?? 0' })])} />);

    const fix = screen.getByRole('figure', { name: 'Suggested fix' });
    expect(fix.querySelector('code')?.textContent.trim()).toBe('value ?? 0');
  });

  it.each([null, ''])('shows no fix block when the fix is %j', (suggestedFix) => {
    render(<CommentList feed={fed([aComment({ suggestedFix })])} />);

    expect(screen.getByText('The value can be null here.')).toBeTruthy();
    expect(screen.queryByRole('figure', { name: 'Suggested fix' })).toBeNull();
  });

  it('takes the heading from the body’s title line, not the title field', () => {
    render(<CommentList feed={fed([aComment({ title: 'Stale title' })])} />);

    expect(screen.getAllByText('Null check missing')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Null check missing' })).toBeTruthy();
    expect(screen.queryByText('Stale title')).toBeNull();
  });
});
