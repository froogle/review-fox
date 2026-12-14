import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ReviewFocusProvider } from '../sessionState/reviewFocus';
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
