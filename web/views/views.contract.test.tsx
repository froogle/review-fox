import { act, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeAll, describe, expect, expectTypeOf, it } from 'vitest';

import { fdnLayered } from '../testing/diagramFixtures';
import { warmMap } from '../testing/warmMap';
import * as views from './index';
import {
  type CommentFeed,
  commentFeed,
  CommentList,
  CommentMap,
  type FeedEvent,
  type FeedRun,
  type ReviewComment,
  type SessionMapView,
  useCommentFeed,
} from './index';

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

beforeAll(async () => {
  await warmMap();
}, 15_000);

describe('the views entry', () => {
  it('exports the feed, its hook and both views', () => {
    expect(Object.keys(views)).toStrictEqual(
      expect.arrayContaining(['commentFeed', 'useCommentFeed', 'CommentList', 'CommentMap']),
    );
  });

  it('takes the props and events a parent passes', () => {
    expectTypeOf<{ type: 'comment'; comment: ReviewComment }>().toExtend<FeedEvent>();
    expectTypeOf<{
      type: 'agent-ended';
      run: { id: number; agentKey: string; status: FeedRun['status'] };
    }>().toExtend<FeedEvent>();
    expectTypeOf<{ feed: CommentFeed }>().toExtend<ComponentProps<typeof CommentList>>();
    expectTypeOf<ComponentProps<typeof CommentList>>().toHaveProperty('onOpenLocation');
    expectTypeOf<(comment: ReviewComment) => void>().toExtend<
      NonNullable<ComponentProps<typeof CommentList>['onOpenLocation']>
    >();
    expectTypeOf<{
      map: SessionMapView | null;
      comment: ReviewComment;
      feed: CommentFeed;
    }>().toExtend<ComponentProps<typeof CommentMap>>();
    expectTypeOf<ComponentProps<typeof CommentMap>>().toHaveProperty('onOpenLocation');
    expectTypeOf<(comment: ReviewComment) => void>().toExtend<
      NonNullable<ComponentProps<typeof CommentMap>['onOpenLocation']>
    >();
    expectTypeOf<CommentFeed>().toExtend<Parameters<typeof useCommentFeed>[0]>();
    expectTypeOf(useCommentFeed).returns.toExtend<{
      comments: ReviewComment[];
      reviewing: boolean;
    }>();
  });
});

describe('CommentList from the entry', () => {
  it('shows a fed comment’s title once, its file:line, severity and body', () => {
    render(<CommentList feed={fed([aComment()])} />);

    expect(screen.getAllByText('Null check missing')).toHaveLength(1);
    const card = cardOf('Null check missing');
    expect(within(card).getByRole('button', { name: /src\/app\.ts:10/ })).toBeTruthy();
    expect(within(card).getByText('major')).toBeTruthy();
    expect(within(card).getByText('The value can be null here.')).toBeTruthy();
  });

  it('keeps one card when the same comment id comes again', () => {
    render(
      <CommentList
        feed={fed([aComment(), aComment({ body: '**Null check missing**\n\nStill null.' })])}
      />,
    );

    expect(screen.getAllByRole('heading', { name: 'Null check missing' })).toHaveLength(1);
  });

  it('folds a repeat of an earlier comment away', () => {
    render(
      <CommentList
        feed={fed([
          aComment(),
          aComment({
            id: 2,
            duplicate: true,
            title: 'Repeat one',
            body: '**Repeat one**\n\nAgain.',
          }),
        ])}
      />,
    );

    const fold = cardOf('Repeat one').closest('details');
    expect(fold?.open).toBe(false);
    expect(cardOf('Null check missing').closest('details')).toBeNull();
  });

  it('keeps only an absolute https link live in a comment and shows relative ones as text', () => {
    render(
      <CommentList
        feed={fed([
          aComment({
            body: '**Null check missing**\n\n[rel](/account/logout) [proto](//evil.example) [ok](https://example.com)',
          }),
        ])}
      />,
    );

    const card = cardOf('Null check missing');
    expect(within(card).queryByRole('link', { name: 'rel' })).toBeNull();
    expect(within(card).queryByRole('link', { name: 'proto' })).toBeNull();
    expect(within(card).getByRole('link', { name: 'ok' }).getAttribute('href')).toStrictEqual(
      'https://example.com',
    );
    expect(card.textContent).toContain('rel proto ok');
  });

  it('says Reviewing… until every expected run has ended', () => {
    const feed = fed([], [run(1), run(2)]);
    render(<CommentList feed={feed} />);

    act(() => feed.add({ type: 'agent-ended', run: run(1, 'done') }));
    expect(screen.getByText('Reviewing…')).toBeTruthy();

    act(() => feed.add({ type: 'agent-ended', run: run(2, 'error') }));
    expect(screen.queryByText('Reviewing…')).toBeNull();
  });
});

describe('CommentMap from the entry', () => {
  it('shows a badge on the box holding the comment’s file', async () => {
    const comment = aComment({
      file: 'packs/logistics_ui/app/components/logistics_ui/freight_delivery_notes/parcel_status_badge.rb',
    });
    const map: SessionMapView = {
      graph: fdnLayered,
      layout: { positions: {}, layers: {}, groups: {} },
      stale: false,
    };
    render(<CommentMap map={map} comment={comment} feed={fed([comment])} />);

    const box = (
      await screen.findByText('ParcelStatusBadge', {}, { timeout: 12_000 })
    ).closest<HTMLElement>('.react-flow__node');
    if (!box) throw new Error('no box for ParcelStatusBadge');
    expect(within(box).getByRole('button', { name: /finding/ })).toBeTruthy();
  }, 15_000);
});
