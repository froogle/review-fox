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

class StubEditor {
  selected: Selected[] = [];
  pressed: MouseDown[] = [];
  current: monaco.Selection | null = null;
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
  pick(line: number, column: number, endLine: number, endColumn: number) {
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
    for (const f of this.selected) f({ selection, source: 'mouse' });
  }
  click(type: number, lineNumber: number, column: number) {
    this.pick(lineNumber, column, lineNumber, column);
    for (const f of this.pressed) f({ target: { type, position: { lineNumber, column } } });
  }
}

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
  it('reports the lines of a real selection', () => {
    const { editor, onSelectLines } = render();
    editor.pick(3, 2, 5, 4);
    expect(onSelectLines).toHaveBeenCalledWith({ line: 3, endLine: 5 });
  });

  it('reports a line picked in the gutter, which selects it whole', () => {
    const { editor, onSelectLines } = render();
    editor.pick(9, 1, 10, 1);
    expect(onSelectLines).toHaveBeenCalledWith({ line: 9, endLine: 9 });
  });

  it('reports the empty last line picked by its line number, which selects nothing', () => {
    const { editor, onSelectLines } = render();
    editor.click(GUTTER, 12, 1);
    expect(onSelectLines).toHaveBeenCalledWith({ line: 12, endLine: 12 });
  });

  it('reports nothing for a plain click, which only places the caret', () => {
    const { editor, onSelectLines } = render();
    editor.click(TEXT, 9, 4);
    expect(onSelectLines).not.toHaveBeenCalled();
  });
});
