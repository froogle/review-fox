import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DraftEditsProvider } from '../sessionState/draftEdits';
import { type Expanded, ReviewFocusProvider } from '../sessionState/reviewFocus';
import { aDraft, aDraftsApi, aReviewFocus } from '../testing/builders';
import { DraftQueue } from './DraftQueue';

const drafts = {
  ...aDraftsApi(),
  drafts: [aDraft({ id: 1, state: 'accepted' }), aDraft({ id: 2, state: 'posted' })],
  suppressed: [aDraft({ id: 3, state: 'suppressed' })],
};
const queue = (current: number | null) => (
  <ReviewFocusProvider value={aReviewFocus({ current })}>
    <DraftQueue drafts={drafts} />
  </ReviewFocusProvider>
);
const openGroups = () =>
  ['Decided (1)', 'Posted (1)', '1 suppressed'].filter(
    (name) => screen.getByRole<HTMLDetailsElement>('group', { name }).open,
  );

describe('the folded groups of the draft queue', () => {
  // jsdom has no scrollIntoView; the current draft's card is scrolled into view.
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('opens Decided and Posted while one of their drafts is current, but not Suppressed', () => {
    const { rerender } = render(queue(null));
    expect(openGroups()).toEqual([]);
    rerender(queue(1));
    expect(openGroups()).toEqual(['Decided (1)']);
    rerender(queue(2));
    expect(openGroups()).toEqual(['Posted (1)']);
    rerender(queue(3));
    expect(openGroups()).toEqual([]);
  });

  it('keeps a group opened by hand open', async () => {
    const { rerender } = render(queue(null));
    for (const name of ['Decided (1)', 'Posted (1)', '1 suppressed'])
      await userEvent.click(screen.getByText(name));
    rerender(queue(null));
    expect(openGroups()).toEqual(['Decided (1)', 'Posted (1)', '1 suppressed']);
  });
});

describe('scrolling the current draft into view', () => {
  const scrollIntoView = vi.fn<(options?: ScrollIntoViewOptions) => void>();
  beforeEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const isCard = (el: Element) => el instanceof HTMLElement && el.dataset['draftId'] !== undefined;
  const targetOf = (el: unknown) => {
    if (!(el instanceof HTMLElement)) return 'other';
    if (el.classList.contains('draft-expansion-row')) return 'expansion row';
    return isCard(el) ? 'card' : 'other';
  };
  const measured = (card: number, list: number) => {
    const height = (el: Element) => (isCard(el) ? card : list);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return DOMRect.fromRect({ width: 300, height: height(this) });
    });
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return height(this);
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return height(this);
    });
  };
  const one = { ...aDraftsApi(), drafts: [aDraft({ id: 1 })] };
  const shown = (expanded: Expanded | null) => (
    <ReviewFocusProvider value={aReviewFocus({ current: 1, expanded })}>
      <DraftEditsProvider>
        <DraftQueue drafts={one} />
      </DraftEditsProvider>
    </ReviewFocusProvider>
  );
  const scrolls = (card: number, list: number, ...steps: (Expanded | null)[]) => {
    scrollIntoView.mockClear();
    measured(card, list);
    const [first = null, ...rest] = steps;
    const { rerender, unmount } = render(shown(first));
    for (const step of rest) {
      scrollIntoView.mockClear();
      rerender(shown(step));
    }
    unmount();
    vi.restoreAllMocks();
    return scrollIntoView.mock.contexts.map((el: unknown, n) => ({
      on: targetOf(el),
      ...scrollIntoView.mock.calls[n]?.[0],
    }));
  };
  const code: Expanded = { draftId: 1, show: 'code' };
  const diagram: Expanded = { draftId: 1, show: 'diagram' };

  it("keeps a tall draft's code in view", () => {
    expect(scrolls(900, 600, code).at(-1)).toEqual({
      on: 'expansion row',
      block: 'start',
      behavior: 'smooth',
    });
    expect(scrolls(900, 600, null).at(-1)).toEqual({
      on: 'card',
      block: 'start',
      behavior: 'smooth',
    });
    expect(scrolls(300, 600, code).at(-1)).toEqual({
      on: 'card',
      block: 'nearest',
      behavior: 'smooth',
    });
    expect(scrolls(600, 600, null).at(-1)).toEqual({
      on: 'card',
      block: 'nearest',
      behavior: 'smooth',
    });
    const switched = scrolls(900, 600, code, diagram);
    expect(switched.length).toBeGreaterThan(0);
    expect(switched.at(-1)).toEqual({ on: 'expansion row', block: 'start', behavior: 'smooth' });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(scrolls(900, 600, code).at(-1)).toEqual({
      on: 'expansion row',
      block: 'start',
      behavior: 'auto',
    });
  });
});
