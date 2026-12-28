import { describe, expect, it } from 'vitest';

import { draftEdges } from './draftEdges';

const draft = (id: number, line: number, endLine: number, onDiff = true) => ({
  id,
  line,
  endLine,
  onDiff,
});

describe('draftEdges (one outline per draft block)', () => {
  it('gives a one-line draft sides, top and bottom on that line', () => {
    expect(draftEdges([draft(1, 5, 5)], null)).toEqual([
      { line: 5, endLine: 5, className: 'rb-draft-on rb-draft-sides', edge: 'sides' },
      { line: 5, endLine: 5, className: 'rb-draft-on rb-draft-top', edge: 'top' },
      { line: 5, endLine: 5, className: 'rb-draft-on rb-draft-bottom', edge: 'bottom' },
    ]);
  });

  it('gives a longer draft sides over all its lines, top on the first and bottom on the last', () => {
    expect(draftEdges([draft(1, 3, 6)], null)).toEqual([
      { line: 3, endLine: 6, className: 'rb-draft-on rb-draft-sides', edge: 'sides' },
      { line: 3, endLine: 3, className: 'rb-draft-on rb-draft-top', edge: 'top' },
      { line: 6, endLine: 6, className: 'rb-draft-on rb-draft-bottom', edge: 'bottom' },
    ]);
  });

  it('marks all three parts of an off-diff draft rb-draft-off', () => {
    expect(draftEdges([draft(1, 3, 4, false)], null)).toEqual([
      { line: 3, endLine: 4, className: 'rb-draft-off rb-draft-sides', edge: 'sides' },
      { line: 3, endLine: 3, className: 'rb-draft-off rb-draft-top', edge: 'top' },
      { line: 4, endLine: 4, className: 'rb-draft-off rb-draft-bottom', edge: 'bottom' },
    ]);
  });

  it('adds rb-draft-current to all three parts of the current draft only, keeping draft order', () => {
    expect(draftEdges([draft(1, 2, 3), draft(2, 8, 8, false)], 1)).toEqual([
      {
        line: 2,
        endLine: 3,
        className: 'rb-draft-on rb-draft-current rb-draft-sides',
        edge: 'sides',
      },
      { line: 2, endLine: 2, className: 'rb-draft-on rb-draft-current rb-draft-top', edge: 'top' },
      {
        line: 3,
        endLine: 3,
        className: 'rb-draft-on rb-draft-current rb-draft-bottom',
        edge: 'bottom',
      },
      { line: 8, endLine: 8, className: 'rb-draft-off rb-draft-sides', edge: 'sides' },
      { line: 8, endLine: 8, className: 'rb-draft-off rb-draft-top', edge: 'top' },
      { line: 8, endLine: 8, className: 'rb-draft-off rb-draft-bottom', edge: 'bottom' },
    ]);
  });
});
