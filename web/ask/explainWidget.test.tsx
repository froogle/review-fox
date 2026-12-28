import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as monaco from 'monaco-editor';
import { type ReactNode, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LineRange } from '../api';
import { CommentForm } from '../code/CommentForm';
import {
  fileTarget,
  type ReviewFocus,
  ReviewFocusProvider,
  type TextSelection,
  useReviewFocusState,
} from '../sessionState/reviewFocus';
import { aChangedFile } from '../testing/builders';
import { useExplainWidget } from './explainWidget';

vi.mock('monaco-editor', () => ({
  editor: { ContentWidgetPositionPreference: { EXACT: 0, ABOVE: 1, BELOW: 2 } },
  KeyCode: { Escape: 9 },
}));

const LINE_HEIGHT_PX = 20;
const lineTop = (line: number) => (line - 1) * LINE_HEIGHT_PX;
const midLine51Scroll = lineTop(51) + 5;

const asSelection = (s: TextSelection) => {
  const end = { lineNumber: s.endLineNumber, column: s.endColumn };
  return {
    ...s,
    isEmpty: () => s.startLineNumber === s.endLineNumber && s.startColumn === s.endColumn,
    getEndPosition: () => end,
    getPosition: () => end,
  };
};

class StubEditor {
  private onSelection: ((e: { selection: unknown; source: string }) => void)[] = [];
  private onLayout: (() => void)[] = [];
  private onScroll: (() => void)[] = [];
  private onKey: ((e: { keyCode: number; preventDefault: () => void }) => void)[] = [];
  scrollTop = 0;
  selection: TextSelection | null = null;
  container: HTMLElement | null = null;
  lineEndLeft = 100;
  lineEndLefts: Record<number, number> = {};
  contentWidth = 800;
  widgets = new Map<string, monaco.editor.IContentWidget>();

  onDidChangeCursorSelection(f: (e: { selection: unknown; source: string }) => void) {
    this.onSelection.push(f);
    return { dispose: () => (this.onSelection = this.onSelection.filter((g) => g !== f)) };
  }
  onDidLayoutChange(f: () => void) {
    this.onLayout.push(f);
    return { dispose: () => (this.onLayout = this.onLayout.filter((g) => g !== f)) };
  }
  onDidScrollChange(f: () => void) {
    this.onScroll.push(f);
    return { dispose: () => (this.onScroll = this.onScroll.filter((g) => g !== f)) };
  }
  laidOut() {
    for (const f of this.onLayout) f();
  }
  scrolled() {
    for (const f of this.onScroll) f();
  }
  onKeyDown(f: (e: { keyCode: number; preventDefault: () => void }) => void) {
    this.onKey.push(f);
    return { dispose: () => (this.onKey = this.onKey.filter((g) => g !== f)) };
  }
  press(keyCode: number, preventDefault: () => void) {
    for (const f of this.onKey) f({ keyCode, preventDefault });
  }
  addContentWidget(w: monaco.editor.IContentWidget) {
    this.widgets.set(w.getId(), w);
    document.body.append(w.getDomNode());
  }
  removeContentWidget(w: monaco.editor.IContentWidget) {
    w.getDomNode().remove();
  }
  getLayoutInfo() {
    return { contentLeft: 0, contentWidth: this.contentWidth };
  }
  getScrolledVisiblePosition({ lineNumber }: monaco.IPosition) {
    return {
      left: this.lineEndLefts[lineNumber] ?? this.lineEndLeft,
      top: 0,
      height: LINE_HEIGHT_PX,
    };
  }
  getModel() {
    return { getLineMaxColumn: () => 1, getLineCount: () => 100 };
  }
  focus() {}
  getContainerDomNode() {
    return this.container;
  }
  getScrollTop() {
    return this.scrollTop;
  }
  setScrollTop(top: number) {
    this.scrollTop = top;
  }
  getTopForLineNumber(line: number) {
    return lineTop(line);
  }
  getVisibleRanges() {
    return [{ startLineNumber: Math.floor(this.scrollTop / LINE_HEIGHT_PX) + 1 }];
  }
  setSelection(s: TextSelection) {
    this.select(s, 'api');
  }
  getSelection() {
    return this.selection && asSelection(this.selection);
  }
  setPosition({ lineNumber, column }: monaco.IPosition) {
    this.setSelection({
      startLineNumber: lineNumber,
      startColumn: column,
      endLineNumber: lineNumber,
      endColumn: column,
    });
  }
  select(s: TextSelection, source = 'mouse') {
    this.selection = s;
    const selection = asSelection(s);
    for (const f of this.onSelection) f({ selection, source });
  }
}

const sel = (line: number, endLine: number): TextSelection => ({
  startLineNumber: line,
  startColumn: 1,
  endLineNumber: endLine,
  endColumn: 6,
});

const aFile = aChangedFile({ path: 'src/a.ts' });

let focus: ReviewFocus;
function Harness({ editor, children }: { editor: StubEditor; children?: ReactNode }): ReactNode {
  const f = useReviewFocusState(
    { drafts: [], setState: async () => {}, acceptEdit: async () => {} },
    [aFile],
  );
  focus = f;
  return (
    <ReviewFocusProvider value={f}>{children ?? <Widget editor={editor} />}</ReviewFocusProvider>
  );
}
function Widget({
  editor,
  onComment = () => {},
  commenting = null,
}: {
  editor: StubEditor;
  onComment?: (range: LineRange) => void;
  commenting?: LineRange | null;
}): ReactNode {
  return useExplainWidget(
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a stub of the few ICodeEditor members the widget uses (above)
    editor as unknown as monaco.editor.ICodeEditor,
    1,
    'src/a.ts',
    onComment,
    commenting,
  );
}
function FileView({ editor }: { editor: StubEditor }): ReactNode {
  const [range, setRange] = useState<LineRange | null>(null);
  return (
    <section className="code-file">
      <div
        ref={(node) => {
          editor.container = node;
        }}
      />
      <Widget editor={editor} onComment={setRange} commenting={range} />
      {range && <CommentForm file="src/a.ts" range={range} onSubmit={async () => setRange(null)} />}
    </section>
  );
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          `${JSON.stringify({ explanation: 'It calls `src/b.ts:3`.', symbols: [], cached: true })}\n`,
        ),
    ),
  );
});
async function explained() {
  const editor = new StubEditor();
  render(<Harness editor={editor} />);
  act(() => focus.open(fileTarget(aFile)));
  act(() => editor.select(sel(10, 12)));
  await userEvent.click(screen.getByRole('button', { name: 'Explain selection' }));
  const dialog = await screen.findByRole('dialog', { name: 'Explanation of src/a.ts:10-12' });
  await within(dialog).findByRole('button', { name: 'src/b.ts:3' });
  editor.setScrollTop(midLine51Scroll);
  return { editor, dialog };
}

describe('explain widget: Back to Explain (#68)', () => {
  it('following a reference records where the explanation was, scrolled as at the click', async () => {
    const { dialog } = await explained();

    await userEvent.click(within(dialog).getByRole('button', { name: 'src/b.ts:3' }));

    expect(focus.origin).toEqual({
      path: 'src/a.ts',
      range: { line: 10, endLine: 12 },
      selection: sel(10, 12),
      scroll: { line: 51, offset: 5 },
      code: fileTarget(aFile),
    });
    expect(focus.code).toMatchObject({ active: 'src/b.ts' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a new Explain clears the way back', async () => {
    const { editor, dialog } = await explained();
    await userEvent.click(within(dialog).getByRole('button', { name: 'src/b.ts:3' }));
    expect(focus.origin).not.toBeNull();

    act(() => editor.select(sel(20, 21)));
    await userEvent.click(screen.getByRole('button', { name: 'Explain selection' }));

    expect(focus.origin).toBeNull();
  });

  it('on Back, restores the selection and scroll and reopens the explanation, once', async () => {
    const { editor, dialog } = await explained();
    await userEvent.click(within(dialog).getByRole('button', { name: 'src/b.ts:3' }));
    editor.setScrollTop(0);
    act(() => editor.select(sel(1, 1)));

    act(() => focus.back());

    expect(editor.selection).toEqual(sel(10, 12));
    expect(editor.scrollTop).toBe(midLine51Scroll);
    expect(
      await screen.findByRole('dialog', { name: 'Explanation of src/a.ts:10-12' }),
    ).toBeTruthy();
    expect(focus.reopen).toBeNull(); // acknowledged, so a remount won't reopen it again
  });
});

describe('explain widget: Esc', () => {
  const ESCAPE = 9;

  it('with the popover open, closes only the popover and keeps Esc from going further', async () => {
    const { editor } = await explained();

    const preventDefault = vi.fn();
    act(() => editor.press(ESCAPE, preventDefault));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(preventDefault).toHaveBeenCalled();
  });

  it('with the popover closed, leaves Esc alone', () => {
    const editor = new StubEditor();
    render(<Harness editor={editor} />);
    act(() => editor.select(sel(10, 12)));

    const preventDefault = vi.fn();
    act(() => editor.press(ESCAPE, preventDefault));

    expect(preventDefault).not.toHaveBeenCalled();
  });
});

describe('explain widget: Comment', () => {
  it('opens the comment form for the selected lines with the cursor in its box', async () => {
    const editor = new StubEditor();
    render(
      <Harness editor={editor}>
        <FileView editor={editor} />
      </Harness>,
    );
    act(() => editor.select(sel(3, 5)));
    await userEvent.click(screen.getByRole('button', { name: 'Comment' }));

    const box = await screen.findByRole('textbox', { name: 'New draft on src/a.ts:3–5' });
    await vi.waitFor(() => expect(document.activeElement).toBe(box));
  });

  it('clears the selection, and with it the Comment button, once the draft is added', async () => {
    const editor = new StubEditor();
    render(
      <Harness editor={editor}>
        <FileView editor={editor} />
      </Harness>,
    );
    act(() => editor.select(sel(3, 5)));
    await userEvent.click(screen.getByRole('button', { name: 'Comment' }));
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'New draft on src/a.ts:3–5' }),
      'Why?',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));

    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull());
    expect(editor.getSelection()?.isEmpty()).toBe(true);
  });
});

describe('explain widget: where the selection buttons go', () => {
  const TOO_LONG = 760;
  const placement = (editor: StubEditor) => {
    const placed = editor.widgets.get('rb.explain.button')?.getPosition();
    return { line: placed?.position?.lineNumber, preference: placed?.preference };
  };
  const selected = (lineEndLeft: number, lineEndLefts: Record<number, number> = {}) => {
    const editor = new StubEditor();
    editor.lineEndLeft = lineEndLeft;
    editor.lineEndLefts = lineEndLefts;
    render(<Harness editor={editor} />);
    act(() => editor.select(sel(3, 5)));
    return editor;
  };
  const placed = (lineEndLeft: number, lineEndLefts: Record<number, number> = {}) =>
    placement(selected(lineEndLeft, lineEndLefts));
  const atEndOf = (line: number) => ({ line, preference: [0] });
  const besideLastLine = { line: 5, preference: [2, 1] };

  it('at the end of the last selected line when they fit beside it', () => {
    expect(placed(100)).toEqual(atEndOf(5));
  });

  it('at the end of the nearest earlier selected line that fits, when the last line is too long', () => {
    expect(placed(100, { 5: TOO_LONG })).toEqual(atEndOf(4));
  });

  it('at the end of the line above the selection when no selected line fits', () => {
    expect(placed(100, { 3: TOO_LONG, 4: TOO_LONG, 5: TOO_LONG })).toEqual(atEndOf(2));
  });

  it('at the end of the line below the selection when only that line fits', () => {
    expect(placed(TOO_LONG, { 6: 100 })).toEqual(atEndOf(6));
  });

  it('below or above the last line, kept inside the editor, when no line end near the selection has room', () => {
    expect(placed(TOO_LONG)).toEqual(besideLastLine);
  });

  it('below or above the last line when every line end near the selection is scrolled out of view', () => {
    expect(placed(-1)).toEqual(besideLastLine);
  });

  it('puts them at the line end once a line end that was out of view scrolls in and fits', () => {
    const editor = selected(-1);

    editor.lineEndLeft = 100;
    act(() => editor.scrolled());

    expect(placement(editor)).toEqual(atEndOf(5));
  });

  it('moves them below or above when the editor narrows after selecting, so no line end has room', () => {
    const editor = selected(100);

    editor.contentWidth = 200;
    act(() => editor.laidOut());

    expect(placement(editor)).toEqual(besideLastLine);
  });
});
