import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { LineRange } from '../api';
import { type SelectionInViewEditor, useSelectionInView } from './selectionInView';

class StubEditor implements SelectionInViewEditor {
  layouts = new Set<() => void>();
  view = { startLineNumber: 1, endLineNumber: 23 };
  lineCount = 80;
  revealLines = vi.fn<(start: number, end: number, scrollType?: number) => void>();
  onDidLayoutChange(listener: () => void) {
    this.layouts.add(listener);
    return { dispose: () => this.layouts.delete(listener) };
  }
  getVisibleRanges() {
    return [this.view];
  }
  getModel() {
    return { getLineCount: () => this.lineCount };
  }
  layout() {
    for (const f of this.layouts) f();
  }
  revealed() {
    return this.revealLines.mock.calls.map(([start, end]) => [start, end]);
  }
}

function render(commenting: LineRange | null, fitted = false) {
  const editor = new StubEditor();
  const view = renderHook(
    (props: { commenting: LineRange | null }) =>
      useSelectionInView(editor, props.commenting, fitted),
    {
      initialProps: { commenting },
    },
  );
  return { editor, rerender: (next: LineRange | null) => view.rerender({ commenting: next }) };
}

describe('useSelectionInView', () => {
  it('on the first layout change after the box opens, brings the lines and the three below into view', () => {
    const { editor } = render({ line: 20, endLine: 22 });
    expect(editor.revealLines).not.toHaveBeenCalled();
    editor.layout();
    expect(editor.revealed()).toEqual([[20, 25]]);
  });

  it('leaves the scroll alone on later layout changes, such as the text box growing', () => {
    const { editor } = render({ line: 20, endLine: 22 });
    editor.layout();
    editor.view = { startLineNumber: 1, endLineNumber: 10 };
    editor.layout();
    expect(editor.revealed()).toEqual([[20, 25]]);
  });

  it('brings a range changed while the box is open into view at once', () => {
    const { editor, rerender } = render({ line: 20, endLine: 22 });
    editor.layout();
    rerender({ line: 20, endLine: 26 });
    expect(editor.revealed()).toEqual([
      [20, 25],
      [20, 29],
    ]);
  });

  it('does not scroll when the lines are already in view', () => {
    const { editor } = render({ line: 10, endLine: 12 });
    editor.layout();
    expect(editor.revealLines).not.toHaveBeenCalled();
  });

  it('does not scroll with no box open', () => {
    const { editor } = render(null);
    editor.layout();
    expect(editor.revealLines).not.toHaveBeenCalled();
  });

  it('in fitted code, listens for no layout change and never scrolls when the box opens', () => {
    const { editor } = render({ line: 20, endLine: 22 }, true);
    expect(editor.layouts.size).toBe(0);
    editor.layout();
    editor.layout();
    expect(editor.revealLines).not.toHaveBeenCalled();
  });

  it('in fitted code, does not scroll when the range changes while the box is open', () => {
    const { editor, rerender } = render({ line: 20, endLine: 22 }, true);
    rerender({ line: 20, endLine: 26 });
    expect(editor.revealLines).not.toHaveBeenCalled();
  });

  it('stops at the last line of the file', () => {
    const { editor } = render({ line: 78, endLine: 79 });
    editor.layout();
    expect(editor.revealed()).toEqual([[78, 80]]);
  });
});
