import { act, renderHook } from '@testing-library/react';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { LineRange } from '../api';
import { fittedOptions, useShownLines } from './fitLines';

vi.mock('monaco-editor', () => ({}));

const FIT = { line: 6, endLine: 6 };

describe('fittedOptions', () => {
  it('passes the wrapping it is given to the editor', () => {
    expect([fittedOptions(FIT, 'on').wordWrap, fittedOptions(FIT, 'off').wordWrap]).toEqual([
      'on',
      'off',
    ]);
  });

  it('lets the page scroll past a fitted view and keeps the wheel in a full one', () => {
    expect([
      fittedOptions(FIT, 'off').scrollbar?.alwaysConsumeMouseWheel,
      fittedOptions(null, 'off').scrollbar?.alwaysConsumeMouseWheel,
    ]).toEqual([false, true]);
  });
});

const TALL_FIT = { line: 4, endLine: 8 };

function shownLines(first: LineRange) {
  let commits = 0;
  const hook = renderHook(
    ({ fit }) => {
      useEffect(() => {
        commits++;
      });
      return useShownLines(fit);
    },
    { initialProps: { fit: first } },
  );
  const report = (last: number) => {
    act(() => hook.result.current[1](last));
  };
  return { hook, report, commits: () => commits, shown: () => hook.result.current[0] };
}

describe('useShownLines', () => {
  it('is the fit until a last shown line is reported', () => {
    expect(shownLines(FIT).shown()).toEqual(FIT);
  });

  it('reaches to the last shown line when it is past the fit', () => {
    const view = shownLines(FIT);
    view.report(9);
    expect(view.shown()).toEqual({ line: 6, endLine: 9 });
  });

  it('keeps the whole fit when the last shown line is inside it', () => {
    const view = shownLines(TALL_FIT);
    view.report(7);
    expect(view.shown()).toEqual(TALL_FIT);
  });

  it('ignores a last shown line reported for an earlier fit', () => {
    const view = shownLines(FIT);
    view.report(9);
    view.hook.rerender({ fit: TALL_FIT });
    expect(view.shown()).toEqual(TALL_FIT);
  });

  it('does not update the view when the same last line is reported twice', () => {
    const view = shownLines(FIT);
    view.report(9);
    const before = view.commits();
    view.report(9);
    expect(view.commits()).toBe(before);
  });
});
