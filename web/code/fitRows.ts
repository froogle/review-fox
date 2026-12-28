import type { LineRange } from '../api';

const FEWEST_ROWS = 8;
const MOST_ROWS = 24;

export function lastShown(
  last: number,
  lines: number,
  tall: (line: number) => number,
  row: number,
): number {
  let n = last;
  while (n < lines && tall(n) < FEWEST_ROWS * row) n++;
  while (n > 1 && tall(n) > MOST_ROWS * row && tall(n - 1) > 0) n--;
  return n;
}

export const shownAtMost = (fit: LineRange): LineRange => ({
  line: fit.line,
  endLine: Math.max(fit.endLine, fit.line + FEWEST_ROWS - 1),
});
