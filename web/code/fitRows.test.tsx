import { describe, expect, it } from 'vitest';

import { lastShown } from './fitRows';

const ROW = 20;
const rows = (heights: number[]) => (n: number) =>
  heights.slice(0, n).reduce((sum, h) => sum + h, 0);

describe('lastShown', () => {
  it('keeps the draft and its context when that is 8 to 24 rows', () => {
    expect(lastShown(10, 100, rows(Array.from({ length: 100 }, () => ROW)), ROW)).toBe(10);
  });

  it('shows whole lines down to 8 rows when the draft is shorter, past a comment between them', () => {
    const heights = [ROW, ROW, 33, ROW, ROW, ROW, ROW, ROW, ROW, ROW];
    const last = lastShown(3, heights.length, rows(heights), ROW);
    expect(last).toBe(8);
    expect(rows(heights)(last)).toBeGreaterThanOrEqual(8 * ROW);
  });

  it('ends on the last whole line under 24 rows when the draft is longer', () => {
    const heights = Array.from({ length: 40 }, (_, i) => (i === 5 ? 2 * ROW + 7 : ROW));
    const last = lastShown(40, 40, rows(heights), ROW);
    expect(rows(heights)(last)).toBeLessThanOrEqual(24 * ROW);
    expect(rows(heights)(last + 1)).toBeGreaterThan(24 * ROW);
  });

  it('stops at the end of a short file', () => {
    expect(lastShown(2, 3, rows([ROW, ROW, ROW]), ROW)).toBe(3);
  });
});
