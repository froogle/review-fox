import { describe, expect, it } from 'vitest';

import { lastShown, shownAtMost } from './fitRows';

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

describe('shownAtMost', () => {
  it('stretches a one-line fit to the 8 lines a view of one row each would show', () => {
    expect(shownAtMost({ line: 6, endLine: 6 })).toEqual({ line: 6, endLine: 13 });
  });

  it('stretches a 7-line fit by one line', () => {
    expect(shownAtMost({ line: 4, endLine: 10 })).toEqual({ line: 4, endLine: 11 });
  });

  it('keeps a fit that is already 8 lines or more', () => {
    expect(shownAtMost({ line: 3, endLine: 12 })).toEqual({ line: 3, endLine: 12 });
  });

  it('runs past the end of any file, leaving the read to clamp', () => {
    expect(shownAtMost({ line: 10_000, endLine: 10_000 })).toEqual({
      line: 10_000,
      endLine: 10_007,
    });
  });
});
