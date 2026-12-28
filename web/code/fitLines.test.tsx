import { describe, expect, it, vi } from 'vitest';

import { fittedOptions } from './fitLines';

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
