import { describe, expect, it } from 'vitest';

import { stackCards } from './DraftMargin';

const card = (id: number, top: number, height = 50) => ({ id, top, height });

describe('stackCards (margin cards beside their lines)', () => {
  it('keeps cards at their line when they fit', () => {
    expect(stackCards([card(1, 0), card(2, 200)], 8, null)).toEqual(
      new Map([
        [1, 0],
        [2, 200],
      ]),
    );
  });

  it('nudges overlapping cards down, in line order', () => {
    expect(stackCards([card(2, 20), card(1, 0), card(3, 30)], 8, null)).toEqual(
      new Map([
        [1, 0],
        [2, 58],
        [3, 116],
      ]),
    );
  });

  it('keeps the current card at its line and pushes earlier cards up, when there is room', () => {
    expect(stackCards([card(1, 100), card(2, 120), card(3, 130)], 8, 2)).toEqual(
      new Map([
        [1, 62],
        [2, 120],
        [3, 178],
      ]),
    );
  });

  // #80: the earlier card on the same lines would go above the top of the code view.
  it('moves the current card down rather than push a card on a shown line above the top', () => {
    expect(stackCards([card(1, 10), card(2, 10), card(3, 10)], 8, 2)).toEqual(
      new Map([
        [1, 10],
        [2, 68],
        [3, 126],
      ]),
    );
  });

  it('leaves a card whose own line is scrolled above the top where its line is', () => {
    expect(stackCards([card(1, -300), card(2, 10)], 8, 2)).toEqual(
      new Map([
        [1, -300],
        [2, 10],
      ]),
    );
  });
});
