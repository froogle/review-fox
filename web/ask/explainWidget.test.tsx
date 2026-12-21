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

// The explain widget's part in Back to Explain (#68), with the real hook and review focus and a
// stub Monaco editor: Monaco itself doesn't run in jsdom, but the widget only needs these few
// members of it. Content widgets show their node in the document, so the "?" and the popover
// can be clicked.
vi.mock('monaco-editor', () => ({
  editor: { ContentWidgetPositionPreference: { ABOVE: 1, BELOW: 2 } },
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
  scrollTop = 0;
  selection: TextSelection | null = null;
  container: HTMLElement | null = null;

  onDidChangeCursorSelection(f: (e: { selection: unknown; source: string }) => void) {
    this.onSelection.push(f);
    return { dispose: () => (this.onSelection = this.onSelection.filter((g) => g !== f)) };
  }
  onKeyDown() {
    return { dispose: () => {} };
  }
  addContentWidget(w: monaco.editor.IContentWidget) {
    document.body.append(w.getDomNode());
  }
  removeContentWidget(w: monaco.editor.IContentWidget) {
    w.getDomNode().remove();
  }
  getLayoutInfo() {
    return { contentWidth: 800 };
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
