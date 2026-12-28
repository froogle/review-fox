import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { Reveal } from '../sessionState/reviewFocus';
import { type RevealDiff, type RevealEditor, useReveal } from './reveal';

function fakeEditor() {
  const clear = vi.fn();
  return {
    revealLineNearTop: vi.fn(),
    setPosition: vi.fn(),
    createDecorationsCollection: vi.fn((_marks: unknown[]) => ({ clear })),
    clear,
  } satisfies RevealEditor & { clear: () => void };
}

function fakeDiff(computedAtFirst: boolean) {
  let computed = computedAtFirst;
  const listeners = new Set<() => void>();
  const diff = {
    getLineChanges: () => (computed ? [] : null),
    onDidUpdateDiff: (listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  } satisfies RevealDiff;
  const update = () => {
    computed = true;
    for (const l of listeners) l();
  };
  return { diff, update };
}

describe('useReveal', () => {
  it('scrolls to the line and puts the cursor on it', () => {
    const editor = fakeEditor();
    renderHook(() => useReveal(editor, { file: 'a.ts', line: 99 }));
    expect(editor.revealLineNearTop).toHaveBeenCalledWith(99);
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 99, column: 1 });
  });

  it('marks the line a link in a draft led to, until the code moves on', () => {
    const editor = fakeEditor();
    const linked: Reveal = { file: 'a.ts', line: 54, from: 3 };
    const view = renderHook(({ reveal }) => useReveal(editor, reveal), {
      initialProps: { reveal: linked },
    });
    const [marks] = editor.createDecorationsCollection.mock.calls[0] ?? [];
    const end = Number.MAX_SAFE_INTEGER;
    expect(marks).toEqual([
      {
        range: { startLineNumber: 54, startColumn: 1, endLineNumber: 54, endColumn: 1 },
        options: {
          isWholeLine: true,
          className: 'rb-link-target',
          linesDecorationsClassName: 'rb-link-target-gutter',
        },
      },
      {
        range: { startLineNumber: 54, startColumn: 1, endLineNumber: 54, endColumn: 1 },
        options: { className: 'rb-link-target-top', showIfCollapsed: true },
      },
      {
        range: { startLineNumber: 54, startColumn: end, endLineNumber: 54, endColumn: end },
        options: { className: 'rb-link-target-bottom', showIfCollapsed: true },
      },
    ]);
    view.rerender({ reveal: { file: 'a.ts', line: 54 } });
    expect(editor.clear).toHaveBeenCalledTimes(1);
    expect(editor.createDecorationsCollection).toHaveBeenCalledTimes(1);
  });

  it('scrolls again once the diff arrives, as its removed lines move the line down', () => {
    const editor = fakeEditor();
    const { diff, update } = fakeDiff(false);
    renderHook(() => useReveal(editor, { file: 'a.ts', line: 99 }, diff));
    expect(editor.revealLineNearTop).toHaveBeenCalledTimes(1);
    update();
    expect(editor.revealLineNearTop).toHaveBeenCalledTimes(2);
    update();
    expect(editor.revealLineNearTop).toHaveBeenCalledTimes(2);
  });

  it('scrolls once when the diff is already there', () => {
    const editor = fakeEditor();
    const { diff, update } = fakeDiff(true);
    renderHook(() => useReveal(editor, { file: 'a.ts', line: 99 }, diff));
    update();
    expect(editor.revealLineNearTop).toHaveBeenCalledTimes(1);
  });

  it('leaves the scroll alone once the reveal is replaced before the diff arrives', () => {
    const editor = fakeEditor();
    const { diff, update } = fakeDiff(false);
    const view = renderHook(() => useReveal(editor, { file: 'a.ts', line: 99 }, diff));
    view.unmount();
    update();
    expect(editor.revealLineNearTop).toHaveBeenCalledTimes(1);
  });
});
