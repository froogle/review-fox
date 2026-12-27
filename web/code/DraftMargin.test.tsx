import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { Draft } from '../api';
import type { DraftsApi } from '../sessionState/draftQueue';
import { aDraft } from '../testing/builders';
import { FakeGeometry } from '../testing/fakeGeometry';
import { SessionProviders } from '../testing/sessionProviders';
import { DraftMargin } from './DraftMargin';

const draft = (id: number, line: number, title: string): Draft =>
  aDraft({ id, line, endLine: line, body: `**${title}**\n\nBody.` });
const drafts = [
  draft(1, 1, 'At the top'),
  draft(2, 30, 'Further down'),
  draft(3, 500, 'Past the end'),
];

const api: DraftsApi = {
  drafts: [],
  suppressed: [],
  followUps: [],
  restore: () => Promise.resolve(),
  loadError: null,
  loaded: true,
  reload: () => {},
  add: () => Promise.resolve(aDraft()),
  acceptEdit: () => Promise.resolve(),
  setState: () => Promise.resolve(),
  remove: () => Promise.resolve(),
};

const show = (geometry: FakeGeometry | null, ds = drafts) =>
  render(
    <DraftMargin geometry={geometry} drafts={ds} api={api} current={null} onSelect={() => {}} />,
    { wrapper: SessionProviders },
  );
const margin = () => screen.getByRole('list', { name: 'Drafts by line' });
const offset = (title: string) => {
  const card = within(margin()).getByText(title).closest('li');
  if (!card) throw new Error(`"${title}" is not in a card`);
  const translate = /translateY\((-?[\d.]+)px\)/.exec(card.style.transform);
  if (!translate) throw new Error(`card "${title}" is not translated: ${card.style.transform}`);
  return Number(translate[1]);
};

describe('DraftMargin', () => {
  it('sets each card beside its line', () => {
    show(new FakeGeometry(100));
    expect(offset('At the top')).toBe(0);
    expect(offset('Further down')).toBe(29 * 20);
  });

  it('follows the editor’s scroll', () => {
    const geometry = new FakeGeometry(100);
    show(geometry);
    geometry.scrollTo(100);
    expect(offset('Further down')).toBe(29 * 20 - 100);
  });

  it('scrolls the code on a wheel over the margin', () => {
    const geometry = new FakeGeometry(100);
    show(geometry);
    fireEvent.wheel(screen.getByRole('complementary', { name: 'Drafts beside the code' }), {
      deltaY: 40,
    });
    expect(geometry.scrollTop).toBe(40);
    expect(offset('Further down')).toBe(29 * 20 - 40);
  });

  it('formats inline code in a collapsed card’s excerpt, as the drafts list does', () => {
    show(new FakeGeometry(100), [
      aDraft({ id: 9, line: 5, endLine: 5, body: 'These go through `volatile char *` casts' }),
    ]);
    const card = within(margin()).getByRole('listitem');
    expect(within(card).getByText('volatile char *').tagName).toBe('CODE');
    expect(card.textContent).not.toContain('`');
  });

  it('lists drafts past the end of the file above the code', () => {
    show(new FakeGeometry(100));
    const top = screen.getByRole('list', { name: 'Drafts not on a shown line' });
    expect(within(top).getByText('Past the end')).toBeTruthy();
    expect(within(margin()).queryByText('Past the end')).toBeNull();
  });

  it('places nothing until the editor has mounted', () => {
    show(null);
    expect(within(margin()).queryAllByRole('listitem')).toEqual([]);
    expect(screen.queryByText(/No drafts in this file/)).toBeNull();
  });

  it('says when the file has no drafts', () => {
    show(new FakeGeometry(100), []);
    expect(screen.getByText(/No drafts in this file/)).toBeTruthy();
  });
});
