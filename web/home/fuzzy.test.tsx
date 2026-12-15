import { describe, expect, it } from 'vitest';

import { fuzzyMatch } from './fuzzy';

describe('fuzzy match', () => {
  it('matches the letters of the query in order, not necessarily adjacent', () => {
    expect(fuzzyMatch('rvfx', 'review-fox')).toBe(true);
  });

  it('does not match the letters out of order', () => {
    expect(fuzzyMatch('fxrv', 'review-fox')).toBe(false);
  });

  it('ignores case on both sides', () => {
    expect(fuzzyMatch('RF', 'review-fox')).toBe(true);
    expect(fuzzyMatch('rf', 'Review-Fox')).toBe(true);
  });

  it('matches everything with an empty query', () => {
    expect(fuzzyMatch('', 'review-fox')).toBe(true);
    expect(fuzzyMatch('', '')).toBe(true);
  });

  it('does not match a query longer than the text', () => {
    expect(fuzzyMatch('review-foxes', 'review-fox')).toBe(false);
  });
});
