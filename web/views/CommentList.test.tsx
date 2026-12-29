import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { aFeedHolding, aFeedRun, aReviewComment } from '../testing/builders';
import type * as MarkdownModule from '../ui/Markdown';
import { CommentList } from './CommentList';

const markdownRenders = vi.hoisted(() => [] as string[]);

vi.mock('../ui/Markdown', async (importActual) => {
  const actual = await importActual<typeof MarkdownModule>();
  return {
    ...actual,
    Markdown: (props: Parameters<typeof actual.Markdown>[0]) => {
      markdownRenders.push(props.children);
      return <actual.Markdown {...props} />;
    },
  };
});

const rendersOf = (word: string): number =>
  markdownRenders.filter((text) => text.includes(word)).length;

const titled = (id: number, word: string) =>
  aReviewComment({ id, title: word, body: `**${word}**\n\n${word} detail.` });

const cardOf = (title: string): HTMLElement => {
  const card = screen.getByRole('heading', { name: title }).closest('li');
  if (!card) throw new Error(`no card for ${title}`);
  return card;
};

describe('CommentList', () => {
  it('shows a comment’s agent name', () => {
    render(<CommentList feed={aFeedHolding([aReviewComment()])} />);

    expect(within(cardOf('Null check missing')).getByText('Security')).toBeTruthy();
  });

  it('shows a line range when the comment ends on a later line', () => {
    render(<CommentList feed={aFeedHolding([aReviewComment({ line: 10, endLine: 14 })])} />);

    expect(screen.getByRole('button', { name: 'Go to src/app.ts:10–14' })).toBeTruthy();
  });

  it('shows a comment added after mount', () => {
    const feed = aFeedHolding([], [aFeedRun({ id: 1 })]);
    render(<CommentList feed={feed} />);

    act(() => feed.add({ type: 'comment', comment: aReviewComment() }));

    expect(screen.getByRole('heading', { name: 'Null check missing' })).toBeTruthy();
  });

  it('puts repeats of earlier comments in a closed fold, not the list', () => {
    render(
      <CommentList
        feed={aFeedHolding([
          aReviewComment({ id: 1 }),
          aReviewComment({ id: 2, duplicate: true, body: '**Repeat one**\n\nAgain.' }),
          aReviewComment({ id: 3, duplicate: true, body: '**Repeat two**\n\nAgain.' }),
        ])}
      />,
    );

    const fold = screen.getByText('2 repeats of earlier comments').closest('details');
    expect(cardOf('Repeat one').closest('details')).toBe(fold);
    expect(cardOf('Repeat two').closest('details')).toBe(fold);
  });

  it('labels a fold holding one repeat in the singular', () => {
    render(
      <CommentList
        feed={aFeedHolding([
          aReviewComment({ id: 1 }),
          aReviewComment({ id: 2, duplicate: true, body: '**Repeat one**\n\nAgain.' }),
        ])}
      />,
    );

    const fold = screen.getByText('1 repeat of earlier comments').closest('details');
    expect(cardOf('Repeat one').closest('details')).toBe(fold);
    expect(fold?.open).toBe(false);
  });

  it('hands the comment to onOpenLocation when its place is clicked', async () => {
    const comment = aReviewComment();
    const onOpenLocation = vi.fn();
    render(<CommentList feed={aFeedHolding([comment])} onOpenLocation={onOpenLocation} />);

    await userEvent.click(screen.getByRole('button', { name: 'Go to src/app.ts:10' }));

    expect(onOpenLocation).toHaveBeenCalledExactlyOnceWith(comment);
  });

  it('disables the place button when there is no onOpenLocation', () => {
    render(<CommentList feed={aFeedHolding([aReviewComment()])} />);

    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Go to src/app.ts:10' }).disabled,
    ).toBe(true);
  });

  it('redraws no card when the parent passes a new onOpenLocation', () => {
    const feed = aFeedHolding([titled(1, 'First'), titled(2, 'Second')]);
    const { rerender } = render(<CommentList feed={feed} onOpenLocation={() => undefined} />);
    const before = [rendersOf('First'), rendersOf('Second')];

    rerender(<CommentList feed={feed} onOpenLocation={() => undefined} />);

    expect([rendersOf('First'), rendersOf('Second')]).toStrictEqual(before);
  });

  it('hands the comment to the newest onOpenLocation after the parent redraws', async () => {
    const comment = aReviewComment();
    const feed = aFeedHolding([comment]);
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = render(<CommentList feed={feed} onOpenLocation={first} />);
    rerender(<CommentList feed={feed} onOpenLocation={latest} />);

    await userEvent.click(screen.getByRole('button', { name: 'Go to src/app.ts:10' }));

    expect(latest).toHaveBeenCalledExactlyOnceWith(comment);
    expect(first).not.toHaveBeenCalled();
  });

  it('disables the place button when onOpenLocation goes away, and enables it when it comes back', () => {
    const feed = aFeedHolding([aReviewComment()]);
    const place = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Go to src/app.ts:10' });
    const { rerender } = render(<CommentList feed={feed} onOpenLocation={vi.fn()} />);
    expect(place().disabled).toBe(false);

    rerender(<CommentList feed={feed} />);
    expect(place().disabled).toBe(true);

    rerender(<CommentList feed={feed} onOpenLocation={vi.fn()} />);
    expect(place().disabled).toBe(false);
  });

  it('says it is reviewing until every expected run ends, then that there are no comments', () => {
    const feed = aFeedHolding([], [aFeedRun({ id: 1 }), aFeedRun({ id: 2 })]);
    render(<CommentList feed={feed} />);

    act(() => feed.add({ type: 'agent-ended', run: aFeedRun({ id: 1, status: 'done' }) }));
    expect(screen.getByText('Reviewing…')).toBeTruthy();
    expect(screen.queryByText('No comments yet')).toBeNull();

    act(() => feed.add({ type: 'agent-ended', run: aFeedRun({ id: 2, status: 'done' }) }));
    expect(screen.getByText('No comments yet')).toBeTruthy();
    expect(screen.queryByText('Reviewing…')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names every failed reviewer instead of saying there are no comments', () => {
    const security = aFeedRun({ id: 1, agentKey: 'security' });
    const correctness = aFeedRun({ id: 2, agentKey: 'correctness' });
    const feed = aFeedHolding([], [security, correctness]);
    render(<CommentList feed={feed} />);

    act(() => feed.add({ type: 'agent-ended', run: { ...security, status: 'error' } }));
    act(() => feed.add({ type: 'agent-ended', run: { ...correctness, status: 'error' } }));

    expect(screen.getByRole('alert').textContent).toBe('2 reviewers failed: security, correctness');
    expect(screen.queryByText('No comments yet')).toBeNull();
  });

  it('shows the comments of the reviewers that finished beside the one that failed', () => {
    const security = aFeedRun({ id: 1, agentKey: 'security' });
    const correctness = aFeedRun({ id: 2, agentKey: 'correctness' });
    const feed = aFeedHolding([], [security, correctness]);
    render(<CommentList feed={feed} />);

    act(() => feed.add({ type: 'comment', comment: aReviewComment({ runId: 2 }) }));
    act(() => feed.add({ type: 'agent-ended', run: { ...correctness, status: 'done' } }));
    act(() => feed.add({ type: 'agent-ended', run: { ...security, status: 'error' } }));

    expect(screen.getByRole('heading', { name: 'Null check missing' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('1 reviewer failed: security');
  });

  it('shows the first line once when the body has no title line', () => {
    render(<CommentList feed={aFeedHolding([aReviewComment({ body: 'Only a plain line.' })])} />);

    expect(screen.getAllByText('Only a plain line.')).toHaveLength(1);
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('takes the heading from the body’s title line, not the title field', () => {
    render(<CommentList feed={aFeedHolding([aReviewComment({ title: 'Stale title' })])} />);

    expect(screen.getAllByText('Null check missing')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Null check missing' })).toBeTruthy();
    expect(screen.queryByText('Stale title')).toBeNull();
  });

  it('draws only the new card when a comment arrives', () => {
    const feed = aFeedHolding([titled(1, 'First'), titled(2, 'Second')]);
    render(<CommentList feed={feed} />);
    const before = [rendersOf('First'), rendersOf('Second')];

    act(() => feed.add({ type: 'comment', comment: titled(3, 'Third') }));

    expect([rendersOf('First'), rendersOf('Second')]).toEqual(before);
    expect(rendersOf('Third')).toBeGreaterThan(0);
  });

  it('redraws only the card whose comment is replaced by id', () => {
    const feed = aFeedHolding([titled(1, 'First'), titled(2, 'Second')]);
    render(<CommentList feed={feed} />);
    const [first, second] = [rendersOf('First'), rendersOf('Second')];

    act(() => feed.add({ type: 'comment', comment: titled(1, 'First') }));

    expect(rendersOf('First')).toBeGreaterThan(first);
    expect(rendersOf('Second')).toBe(second);
  });

  it('keeps only absolute http(s) links live in a card’s title, body and fix', () => {
    render(
      <CommentList
        feed={aFeedHolding([
          aReviewComment({
            body: [
              '**Logout [rel](/account/logout) and [ok](https://example.com)**',
              'See [rel](/account/logout), [far](//evil.com) and [ok](https://example.com).',
            ].join('\n\n'),
            suggestedFix: 'Follow [fix](/x) and [back](../x) instead.',
          }),
        ])}
      />,
    );

    const card = screen.getByRole('listitem');
    expect(
      within(card)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toStrictEqual(['https://example.com', 'https://example.com']);
    for (const text of ['rel', 'far', 'fix', 'back']) {
      expect(within(card).getAllByText(text).length).toBeGreaterThan(0);
    }
  });
});
