import { describe, expect, it } from 'vitest';

import { hasPaddingRun, wrapFor } from './wrapFor';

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

const change = (os: number, oe: number, ms: number, me: number) => ({
  originalStartLineNumber: os,
  originalEndLineNumber: oe,
  modifiedStartLineNumber: ms,
  modifiedEndLineNumber: me,
  charChanges: undefined,
});
const PLAIN = ['# Title', 'Some prose here.', 'Plain row.', 'More prose.'].join('\n');
const SHORT = ['# Title', 'Some prose here.', 'More prose.', 'End.'].join('\n');
const PADDED_BASE = ['# Title', 'Some prose here.', ROW, 'More prose.', 'End.'].join('\n');

describe('wrapFor (wrap on or off for what the editor shows)', () => {
  it('turns wrap off in the full view when either side has a padding run anywhere', () => {
    expect([
      wrapFor({ head: TEXT, base: null, fit: null, changes: null }),
      wrapFor({ head: PLAIN, base: TEXT, fit: null, changes: null }),
      wrapFor({ head: PLAIN, base: PLAIN, fit: null, changes: null }),
    ]).toEqual(['off', 'off', 'on']);
  });

  it('reads only the head lines inside the fit', () => {
    expect([
      wrapFor({ head: TEXT, base: null, fit: { line: 2, endLine: 2 }, changes: null }),
      wrapFor({ head: TEXT, base: null, fit: { line: 3, endLine: 3 }, changes: null }),
    ]).toEqual(['on', 'off']);
  });

  it('reads the base lines of a change only when its head side touches the fit', () => {
    const changes = [change(3, 3, 3, 3)];
    expect([
      wrapFor({ head: PLAIN, base: TEXT, fit: { line: 3, endLine: 3 }, changes }),
      wrapFor({ head: PLAIN, base: TEXT, fit: { line: 1, endLine: 2 }, changes }),
    ]).toEqual(['off', 'on']);
  });

  it('counts a pure deletion right after the fit, not one a line further on', () => {
    const changes = [change(3, 3, 2, 0)];
    expect([
      wrapFor({ head: SHORT, base: PADDED_BASE, fit: { line: 2, endLine: 2 }, changes }),
      wrapFor({ head: SHORT, base: PADDED_BASE, fit: { line: 1, endLine: 1 }, changes }),
    ]).toEqual(['off', 'on']);
  });

  it('reads only the head when the diff is not computed yet', () => {
    const fit = { line: 2, endLine: 2 };
    expect([
      wrapFor({ head: SHORT, base: PADDED_BASE, fit, changes: null }),
      wrapFor({ head: SHORT, base: PADDED_BASE, fit, changes: [change(3, 3, 2, 0)] }),
    ]).toEqual(['on', 'off']);
  });
});
