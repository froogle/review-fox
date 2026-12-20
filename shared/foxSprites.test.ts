import { describe, expect, it } from 'vitest';

import * as sprites from './foxSprites';
import { FOX_PALETTE, type FoxSprite, pixelRuns } from './foxSprites';

const all = Object.entries(sprites).filter(
  (entry): entry is [string, FoxSprite] => typeof entry[1] === 'object' && 'frames' in entry[1],
);

const stray = (row: string) =>
  Array.from({ length: row.length }, (_, i) => row.charAt(i)).filter(
    (c) => c !== '.' && FOX_PALETTE[c] === undefined,
  );

describe('fox sprites', () => {
  it.each(all)('%s: every frame is the same size, in palette letters', (_, sprite) => {
    const [first] = sprite.frames;
    const width = first?.[0]?.length ?? 0;
    expect(width).toBeGreaterThan(0);
    for (const frame of sprite.frames) {
      expect(frame).toHaveLength(first?.length ?? 0);
      for (const row of frame) {
        expect(row).toHaveLength(width);
        expect(stray(row)).toEqual([]);
      }
    }
    expect(sprite.frames.length === 1 || sprite.ms > 0).toBe(true);
  });

  it('draws a row as runs of one colour, skipping clear pixels', () => {
    expect(pixelRuns(['.OOD', 'K..K'])).toEqual([
      { x: 1, y: 0, width: 2, colour: FOX_PALETTE['O'] },
      { x: 3, y: 0, width: 1, colour: FOX_PALETTE['D'] },
      { x: 0, y: 1, width: 1, colour: FOX_PALETTE['K'] },
      { x: 3, y: 1, width: 1, colour: FOX_PALETTE['K'] },
    ]);
  });
});
