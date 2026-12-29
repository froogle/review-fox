import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReviewComment, SessionMapView } from '../api';
import type * as Layout from '../diagram/layout/diagramLayout';
import { layoutDiagram } from '../diagram/layout/diagramLayout';
import { aFeedHolding, aReviewComment } from '../testing/builders';
import { fdnLayered } from '../testing/diagramFixtures';
import { warmMap } from '../testing/warmMap';
import type { CommentFeed } from './commentFeed';
import { CommentMap } from './CommentMap';

vi.mock('../diagram/layout/diagramLayout', async (importOriginal) => {
  const real = await importOriginal<typeof Layout>();
  return { ...real, layoutDiagram: vi.fn(real.layoutDiagram) };
});

const badgeFile =
  'packs/logistics_ui/app/components/logistics_ui/freight_delivery_notes/parcel_status_badge.rb';

const map: SessionMapView = {
  graph: fdnLayered,
  layout: { positions: {}, layers: {}, groups: {} },
  stale: false,
};

const aBadgeComment = (over: Partial<ReviewComment> = {}) =>
  aReviewComment({ file: badgeFile, ...over });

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
  extra: Partial<ComponentProps<typeof CommentMap>> = {},
) => {
  render(<CommentMap map={map} comment={comment} feed={feed} {...extra} />);
  await screen.findByText('ParcelStatusBadge', {}, { timeout: 5000 });
};

const edgeEl = (name: string): Element => {
  const found = [...document.querySelectorAll('.react-flow__edge')].find((e) =>
    e.getAttribute('aria-label')?.startsWith(name),
  );
  if (!found) throw new Error(`no edge ${name}`);
  return found;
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
  it('marks the file’s box with the worst severity and counts across its comments', async () => {
    const comment = aBadgeComment();
    await drawMap(
      aFeedHolding([comment, aBadgeComment({ id: 2, severity: 'minor', title: 'Spelling' })]),
      comment,
    );

    expect(card('ParcelStatusBadge').className).toMatch('sev-major');
    expect(badgesOf('ParcelStatusBadge')?.getAttribute('aria-label')).toBe(
      '2 findings: 1 major, 1 minor',
    );
  });

  it('adds no badge for a repeat of an earlier comment', async () => {
    const comment = aBadgeComment();
    await drawMap(aFeedHolding([comment, aBadgeComment({ id: 2, duplicate: true })]), comment);

    expect(badgesOf('ParcelStatusBadge')?.getAttribute('aria-label')).toBe('1 finding: 1 major');
  });

  it('lists a comment’s title and agent name in the box’s findings', async () => {
    const comment = aBadgeComment();
    await drawMap(aFeedHolding([comment]), comment);

    const list = openFindings();
    expect(list.getByText('Null check missing')).toBeTruthy();
    expect(list.getByText(/Security/)).toBeTruthy();
  });

  it('takes a finding’s title from the body’s title line, not the title field', async () => {
    const comment = aBadgeComment({ title: 'Field title', body: '**Body title**\n\nDetail.' });
    await drawMap(aFeedHolding([comment]), comment);

    const list = openFindings();
    expect(list.getByText('Body title')).toBeTruthy();
    expect(list.queryByText('Field title')).toBeNull();
  });

  it('hands the comment to onOpenLocation from Go to code', async () => {
    const onOpenLocation = vi.fn();
    const comment = aBadgeComment();
    await drawMap(aFeedHolding([comment]), comment, { onOpenLocation });

    fireEvent.click(openFindings().getByRole('button', { name: 'Go to code' }));

    expect(onOpenLocation.mock.calls).toEqual([[comment]]);
  });

  it('hands the node to onOpenNode when its box is opened', async () => {
    const onOpenNode = vi.fn();
    const comment = aBadgeComment();
    await drawMap(aFeedHolding([comment]), comment, { onOpenNode });

    fireEvent.click(screen.getByRole('button', { name: 'Open ParcelStatusBadge' }));

    expect(onOpenNode.mock.calls).toEqual([
      [expect.objectContaining({ id: 'parcel-status-badge', label: 'ParcelStatusBadge' })],
    ]);
  });

  it('hands a call site to onOpenSite from a pinned link', async () => {
    const onOpenSite = vi.fn();
    const comment = aBadgeComment();
    const withSites: SessionMapView = {
      ...map,
      graph: {
        ...fdnLayered,
        edges: fdnLayered.edges.map((e) =>
          e.from === 'fdn-parcels-table' && e.to === 'parcel-status-badge'
            ? { ...e, sites: [{ file: badgeFile, line: 12 }] }
            : e,
        ),
      },
    };
    await drawMap(aFeedHolding([comment]), comment, { map: withSites, onOpenSite });

    fireEvent.click(edgeEl('fdn-parcels-table → parcel-status-badge'));
    fireEvent.click(screen.getByRole('button', { name: `Open ${badgeFile} at line 12` }));

    expect(onOpenSite.mock.calls).toEqual([[{ file: badgeFile, line: 12 }]]);
  });

  it('disables Go to code when no onOpenLocation is given', async () => {
    const comment = aBadgeComment();
    await drawMap(aFeedHolding([comment]), comment);

    expect(
      openFindings().getByRole<HTMLButtonElement>('button', { name: 'Go to code' }).disabled,
    ).toBe(true);
  });

  it('says the file isn’t on the map when no box holds it', () => {
    const comment = aReviewComment({ file: 'src/elsewhere.ts' });
    render(<CommentMap map={map} comment={comment} feed={aFeedHolding([comment])} />);

    expect(screen.getByText('src/elsewhere.ts isn’t on the map')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
  });

  it('says there is no map yet when map is null', () => {
    const comment = aBadgeComment();
    render(<CommentMap map={null} comment={comment} feed={aFeedHolding([comment])} />);

    const section = screen.getByRole('region', { name: `Map around ${badgeFile}` });
    expect(within(section).getByText('No map yet')).toBeTruthy();
  });

  it('lays the map out once while comments keep arriving, and still counts them', async () => {
    const comment = aBadgeComment();
    const feed = aFeedHolding([comment]);
    await drawMap(feed, comment);

    act(() => {
      for (let id = 2; id <= 21; id++)
        feed.add({ type: 'comment', comment: aBadgeComment({ id }) });
    });

    expect(screen.getByRole('button', { name: /findings?:/ }).getAttribute('aria-label')).toBe(
      '21 findings: 21 major',
    );
    expect(vi.mocked(layoutDiagram)).toHaveBeenCalledTimes(1);
  });
});
