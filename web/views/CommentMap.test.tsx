import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReviewComment } from '../api';
import type * as Layout from '../diagram/layout/diagramLayout';
import { layoutDiagram } from '../diagram/layout/diagramLayout';
import { fdnLayered } from '../testing/diagramFixtures';
import { warmMap } from '../testing/warmMap';
import { type CommentFeed, commentFeed } from './commentFeed';
import { CommentMap, type CommentMapView } from './CommentMap';

vi.mock('../diagram/layout/diagramLayout', async (importOriginal) => {
  const real = await importOriginal<typeof Layout>();
  return { ...real, layoutDiagram: vi.fn(real.layoutDiagram) };
});

const badgeFile =
  'packs/logistics_ui/app/components/logistics_ui/freight_delivery_notes/parcel_status_badge.rb';
const neighbours = ['FDN Parcels Table', 'Carrier Parcel & Submissions', 'Locales (i18n)'];

const map: CommentMapView = {
  graph: fdnLayered,
  layout: { positions: {}, layers: {}, groups: {} },
  stale: false,
};

const aComment = (over: Partial<ReviewComment> = {}): ReviewComment => ({
  id: 1,
  runId: 1,
  agent: { key: 'security', name: 'Security' },
  file: badgeFile,
  line: 10,
  endLine: null,
  severity: 'major',
  title: 'Status colour unchecked',
  body: '**Status colour unchecked**\n\nThe status can be nil here.',
  suggestedFix: null,
  duplicate: false,
  source: { provider: 'claude', model: null, rules: [], runTokens: 'unknown' },
  ...over,
});

const fed = (comments: ReviewComment[]): CommentFeed => {
  const feed = commentFeed([]);
  for (const comment of comments) feed.add({ type: 'comment', comment });
  return feed;
};

const closest = (el: HTMLElement, selector: string): HTMLElement => {
  const found = el.closest<HTMLElement>(selector);
  if (!found) throw new Error(`no ${selector}`);
  return found;
};
const card = (label: string) => closest(screen.getByText(label), '.card');
const node = (label: string) => closest(screen.getByText(label), '.react-flow__node');
const badgesOf = (label: string) =>
  within(node(label)).queryByRole('button', { name: /findings?:/ });

const drawMap = async (
  feed: CommentFeed,
  comment: ReviewComment,
  extra: { onOpenLocation?: (comment: ReviewComment) => void } = {},
) => {
  render(<CommentMap map={map} comment={comment} feed={feed} {...extra} />);
  await screen.findByText('ParcelStatusBadge', {}, { timeout: 5000 });
};

const openFindings = () => {
  const badges = badgesOf('ParcelStatusBadge');
  if (!badges) throw new Error('no badges');
  fireEvent.click(badges);
  return within(screen.getByRole('list', { name: 'Findings in ParcelStatusBadge' }));
};

beforeAll(async () => {
  await warmMap();
}, 15_000);

beforeEach(() => {
  vi.mocked(layoutDiagram).mockClear();
});

describe('CommentMap', () => {
  it('draws the box holding the comment’s file and its neighbours', async () => {
    const comment = aComment();
    await drawMap(fed([comment]), comment);

    for (const label of neighbours) expect(screen.getByText(label)).toBeTruthy();
  }, 15_000);

  it('marks the file’s box with the worst severity and counts across its comments', async () => {
    const comment = aComment();
    await drawMap(
      fed([comment, aComment({ id: 2, severity: 'minor', title: 'Spelling' })]),
      comment,
    );

    expect(card('ParcelStatusBadge').className).toMatch('sev-major');
    expect(badgesOf('ParcelStatusBadge')?.getAttribute('aria-label')).toBe(
      '2 findings: 1 major, 1 minor',
    );
  }, 15_000);

  it('adds no badge for a repeat of an earlier comment', async () => {
    const comment = aComment();
    await drawMap(fed([comment, aComment({ id: 2, duplicate: true })]), comment);

    expect(badgesOf('ParcelStatusBadge')?.getAttribute('aria-label')).toBe('1 finding: 1 major');
  }, 15_000);

  it('lists a comment’s title and agent name in the box’s findings', async () => {
    const comment = aComment();
    await drawMap(fed([comment]), comment);

    const list = openFindings();
    expect(list.getByText('Status colour unchecked')).toBeTruthy();
    expect(list.getByText(/Security/)).toBeTruthy();
  }, 15_000);

  it('hands the comment to onOpenLocation from Go to code', async () => {
    const onOpenLocation = vi.fn();
    const comment = aComment();
    await drawMap(fed([comment]), comment, { onOpenLocation });

    fireEvent.click(openFindings().getByRole('button', { name: 'Go to code' }));

    expect(onOpenLocation.mock.calls).toEqual([[comment]]);
  }, 15_000);

  it('disables Go to code when no onOpenLocation is given', async () => {
    const comment = aComment();
    await drawMap(fed([comment]), comment);

    expect(
      openFindings().getByRole<HTMLButtonElement>('button', { name: 'Go to code' }).disabled,
    ).toBe(true);
  }, 15_000);

  it('says the file isn’t on the map when no box holds it', () => {
    const comment = aComment({ file: 'src/elsewhere.ts' });
    render(<CommentMap map={map} comment={comment} feed={fed([comment])} />);

    expect(screen.getByText('src/elsewhere.ts isn’t on the map')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
  });

  it('says there is no map yet when map is null', () => {
    const comment = aComment();
    render(<CommentMap map={null} comment={comment} feed={fed([comment])} />);

    const section = screen.getByRole('region', { name: `Map around ${badgeFile}` });
    expect(within(section).getByText('No map yet')).toBeTruthy();
  });

  it('lays the map out once while comments keep arriving, and still counts them', async () => {
    const comment = aComment();
    const feed = fed([comment]);
    await drawMap(feed, comment);

    act(() => {
      for (let id = 2; id <= 21; id++) feed.add({ type: 'comment', comment: aComment({ id }) });
    });

    expect(screen.getByRole('button', { name: /findings?:/ }).getAttribute('aria-label')).toBe(
      '21 findings: 21 major',
    );
    expect(vi.mocked(layoutDiagram)).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('gives no box an Expand button', async () => {
    const comment = aComment();
    await drawMap(fed([comment]), comment);

    expect(screen.queryAllByRole('button', { name: /^Expand neighbours of / })).toEqual([]);
  }, 15_000);
});
