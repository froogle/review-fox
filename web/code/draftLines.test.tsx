import { renderHook } from '@testing-library/react';
import type * as monaco from 'monaco-editor';
import { describe, expect, it, vi } from 'vitest';

import { useDraftLines } from './draftLines';

const { GUTTER, TEXT } = vi.hoisted(() => ({ GUTTER: 3, TEXT: 6 }));

vi.mock('monaco-editor', () => ({
  Range: vi.fn(),
  editor: {
    ContentWidgetPositionPreference: {},
    MouseTargetType: { GUTTER_LINE_NUMBERS: GUTTER, CONTENT_TEXT: TEXT },
  },
}));

type Selected = (e: { selection: monaco.Selection; source: string }) => void;
type MouseDown = (e: { target: { type: number; position: monaco.IPosition } }) => void;
type Span = [line: number, column: number, endLine: number, endColumn: number];

class StubEditor {
  selected: Selected[] = [];
  pressed: MouseDown[] = [];
  current: monaco.Selection | null = null;
  dom = document.createElement('div');
  lines = document.createElement('div');
  constructor() {
    this.dom.append(this.lines);
  }
  getDomNode() {
    return this.dom;
  }
  onMouseDown(f: MouseDown) {
    this.pressed.push(f);
    return { dispose: () => {} };
  }
  getSelection() {
    return this.current;
  }
  onDidChangeCursorSelection(f: Selected) {
    this.selected.push(f);
    return { dispose: () => {} };
  }
  createDecorationsCollection() {
    return { clear: () => {} };
  }
  pick(line: number, column: number, endLine: number, endColumn: number, source = 'mouse') {
    const empty = line === endLine && column === endColumn;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the few Selection members useDraftLines reads
    const selection = {
      startLineNumber: line,
      startColumn: column,
      endLineNumber: endLine,
      endColumn,
      isEmpty: () => empty,
    } as unknown as monaco.Selection;
    this.current = selection;
    for (const f of this.selected) f({ selection, source });
  }
  pressOffTheText() {
    this.lines.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  }
  pressInMonacoOrder(type: number, lineNumber: number, column: number, makes: Span) {
    this.pressOffTheText();
    this.pick(...makes);
    for (const f of this.pressed) f({ target: { type, position: { lineNumber, column } } });
  }
  click(type: number, lineNumber: number, column: number) {
    this.pressInMonacoOrder(type, lineNumber, column, [lineNumber, column, lineNumber, column]);
  }
  drag(line: number, column: number, through: [number, number][]) {
    this.click(TEXT, line, column);
    for (const [endLine, endColumn] of through) this.pick(line, column, endLine, endColumn);
  }
}

const release = () => window.dispatchEvent(new MouseEvent('mouseup'));

function render() {
  const editor = new StubEditor();
  const onSelectLines = vi.fn();
  renderHook(() =>
    useDraftLines(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a stub of the few ICodeEditor members the hook uses (above)
      editor as unknown as monaco.editor.ICodeEditor,
      [],
      onSelectLines,
      null,
      () => {},
    ),
  );
  return { editor, onSelectLines };
}

describe('useDraftLines', () => {
  it('reports a drag once, on release, with its final lines', () => {
    const { editor, onSelectLines } = render();
    editor.drag(3, 2, [
      [3, 6],
      [4, 3],
      [5, 4],
    ]);
    expect(onSelectLines).not.toHaveBeenCalled();
    release();
    expect(onSelectLines).toHaveBeenCalledExactlyOnceWith({ line: 3, endLine: 5 });
  });

  it('stops listening for the release once the drag is reported', () => {
    const { editor, onSelectLines } = render();
    editor.drag(3, 2, [
      [4, 3],
      [5, 4],
    ]);
    release();
    release();
    expect(onSelectLines).toHaveBeenCalledOnce();
  });

  it('reports nothing when the window loses focus mid-drag, and still reports keys after', () => {
    const { editor, onSelectLines } = render();
    editor.drag(3, 2, [[5, 4]]);
    window.dispatchEvent(new Event('blur'));
    release();
    expect(onSelectLines).not.toHaveBeenCalled();
    editor.pick(7, 1, 8, 3, 'keyboard');
    expect(onSelectLines).toHaveBeenCalledWith({ line: 7, endLine: 8 });
  });

  it('reports a keyboard selection at once', () => {
    const { editor, onSelectLines } = render();
    editor.pick(3, 2, 5, 4, 'keyboard');
    expect(onSelectLines).toHaveBeenCalledWith({ line: 3, endLine: 5 });
  });

  it('reports a line picked in the gutter once, on release', () => {
    const { editor, onSelectLines } = render();
    editor.pressInMonacoOrder(GUTTER, 9, 1, [9, 1, 10, 1]);
    expect(onSelectLines).not.toHaveBeenCalled();
    release();
    expect(onSelectLines).toHaveBeenCalledExactlyOnceWith({ line: 9, endLine: 9 });
  });

  it('reports a drag down the gutter once, on release, with its final lines', () => {
    const { editor, onSelectLines } = render();
    editor.pressInMonacoOrder(GUTTER, 9, 1, [9, 1, 10, 1]);
    editor.pick(9, 1, 11, 1);
    editor.pick(9, 1, 13, 1);
    expect(onSelectLines).not.toHaveBeenCalled();
    release();
    expect(onSelectLines).toHaveBeenCalledExactlyOnceWith({ line: 9, endLine: 12 });
  });

  it('reports a Shift-click once, on release', () => {
    const { editor, onSelectLines } = render();
    editor.pressInMonacoOrder(TEXT, 5, 4, [3, 2, 5, 4]);
    expect(onSelectLines).not.toHaveBeenCalled();
    release();
    expect(onSelectLines).toHaveBeenCalledExactlyOnceWith({ line: 3, endLine: 5 });
  });

  it('reports a double-click word once, on the second release', () => {
    const { editor, onSelectLines } = render();
    editor.click(TEXT, 7, 4);
    release();
    editor.pressInMonacoOrder(TEXT, 7, 4, [7, 3, 7, 8]);
    expect(onSelectLines).not.toHaveBeenCalled();
    release();
    expect(onSelectLines).toHaveBeenCalledExactlyOnceWith({ line: 7, endLine: 7 });
  });

  it('reports the empty last line picked by its line number, which selects nothing', () => {
    const { editor, onSelectLines } = render();
    editor.click(GUTTER, 12, 1);
    release();
    expect(onSelectLines).toHaveBeenCalledExactlyOnceWith({ line: 12, endLine: 12 });
  });

  it('reports nothing for a press that leaves the old selection as it was, like a scrollbar drag', () => {
    const { editor, onSelectLines } = render();
    editor.pick(20, 1, 22, 9, 'keyboard');
    onSelectLines.mockClear();
    editor.pressOffTheText();
    release();
    expect(onSelectLines).not.toHaveBeenCalled();
  });

  it('reports nothing for a plain click, which only places the caret', () => {
    const { editor, onSelectLines } = render();
    editor.click(TEXT, 9, 4);
    release();
    expect(onSelectLines).not.toHaveBeenCalled();
  });
});
