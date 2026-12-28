import { describe, expect, it } from 'vitest';

import { edgeMark } from './edgeMark';

describe('edgeMark (one outline part as a decoration)', () => {
  it('draws sides as a whole-line mark over all the lines', () => {
    expect(edgeMark({ line: 3, endLine: 6, className: 'rb-draft-sides', edge: 'sides' })).toEqual({
      range: { startLineNumber: 3, startColumn: 1, endLineNumber: 6, endColumn: 1 },
      options: { isWholeLine: true, className: 'rb-draft-sides' },
    });
  });

  it('draws the top as a collapsed mark at the start of the first line, not whole-line', () => {
    expect(edgeMark({ line: 3, endLine: 3, className: 'rb-draft-top', edge: 'top' })).toEqual({
      range: { startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 1 },
      options: { className: 'rb-draft-top', showIfCollapsed: true },
    });
  });

  it('draws the bottom as a collapsed mark past the end of the last line, not whole-line', () => {
    const column = Number.MAX_SAFE_INTEGER;
    expect(edgeMark({ line: 6, endLine: 6, className: 'rb-draft-bottom', edge: 'bottom' })).toEqual(
      {
        range: { startLineNumber: 6, startColumn: column, endLineNumber: 6, endColumn: column },
        options: { className: 'rb-draft-bottom', showIfCollapsed: true },
      },
    );
  });

  it('passes a line past the end of any file through unchanged, with no model', () => {
    const column = Number.MAX_SAFE_INTEGER;
    const at = { line: 10_000, endLine: 10_000, className: 'x' };
    expect([
      edgeMark({ ...at, edge: 'top' }).range,
      edgeMark({ ...at, edge: 'bottom' }).range,
    ]).toEqual([
      { startLineNumber: 10_000, startColumn: 1, endLineNumber: 10_000, endColumn: 1 },
      { startLineNumber: 10_000, startColumn: column, endLineNumber: 10_000, endColumn: column },
    ]);
  });
});
