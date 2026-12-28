import { describe, expect, it } from 'vitest';

import { hasPaddingRun } from './wrapFor';

const pad = (n: number) => ' '.repeat(n);
const ROW = `| \`main.ts\`${pad(38)}| Process startup: reads \`process.env\` and flags.${pad(40)}|`;
const TEXT = ['# Title', 'Some prose here.', ROW, 'More prose.'].join('\n');

describe('hasPaddingRun (20 or more spaces right after text)', () => {
  it('is true for an ARCHITECTURE.md table row', () => {
    expect(hasPaddingRun(ROW)).toBe(true);
  });

  it('is false for 20 or more spaces of leading indentation only', () => {
    expect(hasPaddingRun(`${pad(24)}return value;\n${pad(40)}x`)).toBe(false);
  });

  it('is false for 19 spaces after text and true for 20', () => {
    expect([hasPaddingRun(`a${pad(19)}b`), hasPaddingRun(`a${pad(20)}b`)]).toEqual([false, true]);
  });

  it('is false for tabs', () => {
    expect(hasPaddingRun(`a${'\t'.repeat(30)}b`)).toBe(false);
  });

  it('is false for empty text', () => {
    expect(hasPaddingRun('')).toBe(false);
  });

  it('is true when the padded line is inside the range', () => {
    expect(hasPaddingRun(TEXT, { line: 2, endLine: 3 })).toBe(true);
  });

  it('is false when the padded line is just outside either end of the range', () => {
    expect([
      hasPaddingRun(TEXT, { line: 1, endLine: 2 }),
      hasPaddingRun(TEXT, { line: 4, endLine: 4 }),
    ]).toEqual([false, false]);
  });

  it('reads what lines there are for a range past the end of the text', () => {
    expect(hasPaddingRun(TEXT, { line: 3, endLine: 40 })).toBe(true);
  });
});
