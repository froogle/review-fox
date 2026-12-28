import * as monaco from 'monaco-editor';
import { type ReactNode, useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

import type { LineRange } from '../api';
import { type ScrollSpot, type TextSelection, useReviewFocus } from '../sessionState/reviewFocus';
import { ExplainPanel } from './ExplainPanel';

const { BELOW, ABOVE, EXACT } = monaco.editor.ContentWidgetPositionPreference;
const AT_LINE_END = [EXACT];
const BELOW_OR_ABOVE = [BELOW, ABOVE];
const ACTIONS_WIDTH_PX = 120;

// Head lines of a selection, to explain or comment on: a drag ending at column 1 doesn't include
// that line.
export const linesOf = (s: monaco.Selection): LineRange => ({
  line: s.startLineNumber,
  endLine:
    s.endColumn === 1 && s.endLineNumber > s.startLineNumber
      ? s.endLineNumber - 1
      : s.endLineNumber,
});

const sameRange = (a: LineRange, b: LineRange) => a.line === b.line && a.endLine === b.endLine;

const scrollSpot = (editor: monaco.editor.ICodeEditor): ScrollSpot => {
  const line = editor.getVisibleRanges()[0]?.startLineNumber ?? 1;
  return { line, offset: editor.getScrollTop() - editor.getTopForLineNumber(line) };
};
const scrollTo = (editor: monaco.editor.ICodeEditor, { line, offset }: ScrollSpot) =>
  editor.setScrollTop(editor.getTopForLineNumber(line) + offset);

export function useExplainWidget(
  editor: monaco.editor.ICodeEditor | null,
  sessionId: number,
  path: string,
  onComment: (range: LineRange) => void,
  commenting: LineRange | null,
  diff?: monaco.editor.IDiffEditor | null, // when `editor` is a diff's head side
): ReactNode {
  type Anchor = { range: LineRange; position: monaco.IPosition; selection: TextSelection };
  const [selection, setSelection] = useState<Anchor | null>(null);
  const [open, setOpen] = useState<Anchor | null>(null);
  const [buttonNode, popoverNode] = useMemo(() => {
    const button = document.createElement('div');
    button.className = 'explain-widget';
    const popover = document.createElement('div');
    popover.className = 'explain-popover';
    // Let the popover scroll its own content instead of the editor.
    popover.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    return [button, popover];
  }, []);

  useEffect(() => {
    setSelection(null);
    setOpen(null);
  }, [path]);

  useEffect(() => {
    const s = editor?.getSelection();
    if (commenting === null && s && !s.isEmpty()) editor?.setPosition(s.getPosition());
  }, [editor, commenting]);

  // Memoised, so a re-render doesn't remount the answer's reference buttons (losing keyboard focus).
  const focus = useReviewFocus();
  // Read at the click: the scroll then is where Back returns to.
  const jump = useMemo(
    () =>
      editor && open
        ? focus.explainJump(() => ({
            path,
            range: open.range,
            selection: open.selection,
            scroll: scrollSpot(editor),
          }))
        : undefined,
    [focus, editor, open, path],
  );
  const close = useCallback(() => {
    setOpen(null);
    editor?.focus();
  }, [editor]);
  const onEscape = useEffectEvent((e: monaco.IKeyboardEvent) => {
    if (!open) return;
    e.preventDefault();
    setOpen(null);
  });

  useEffect(() => {
    if (!editor) return;
    const subs = [
      editor.onDidChangeCursorSelection((e) => {
        const s = e.selection;
        const { startLineNumber, startColumn, endLineNumber, endColumn } = s;
        setSelection(
          s.isEmpty()
            ? null
            : {
                range: linesOf(s),
                position: s.getEndPosition(),
                selection: { startLineNumber, startColumn, endLineNumber, endColumn },
              },
        );
      }),
      editor.onKeyDown((e) => {
        if (e.keyCode === monaco.KeyCode.Escape) onEscape(e);
      }),
    ];
    return () => {
      for (const s of subs) s.dispose();
    };
  }, [editor]);

  // Back to Explain (#68). Effect order matters here: this runs after the [path] reset above (a
  // remount's reset would otherwise close the reopened popover), and useHeadEditor (DiffEditor.tsx)
  // calls useReveal before this hook, so on a remount the restored scroll wins over a reveal.
  // @monaco-editor/react sets the model before onMount, so a non-null editor already has it.
  const { reopen, reopened } = focus;
  useEffect(() => {
    if (!editor || reopen?.path !== path) return;
    const { selection: sel, scroll } = reopen;
    editor.setSelection(sel);
    scrollTo(editor, scroll);
    // The inline diff adds its removed-line zones once the diff is computed, moving the lines
    // down: restore again then. (Not disposed on cleanup: reopened() re-runs this effect at once.)
    if (diff && !diff.getLineChanges()) {
      const sub = diff.onDidUpdateDiff(() => {
        sub.dispose();
        scrollTo(editor, scroll);
      });
    }
    setOpen({
      range: reopen.range,
      position: { lineNumber: sel.endLineNumber, column: sel.endColumn },
      selection: sel,
    });
    reopened();
  }, [editor, diff, path, reopen, reopened]);

  const showButton = selection !== null && !(open && sameRange(open.range, selection.range));
  const firstLine = showButton ? selection.range.line : null;
  const lastLine = showButton ? selection.range.endLine : null;
  const [fittingLine, setFittingLine] = useState<number | null>(null);
  useEffect(() => {
    if (!editor || firstLine === null || lastLine === null) return;
    const check = () => setFittingLine(lineWithRoomAtEnd(editor, firstLine, lastLine));
    check();
    const subs = [editor.onDidLayoutChange(check), editor.onDidScrollChange(check)];
    return () => {
      for (const s of subs) s.dispose();
    };
  }, [editor, firstLine, lastLine]);
  const buttonLine = lastLine === null ? null : (fittingLine ?? lastLine);
  useContentWidget(
    editor,
    'rb.explain.button',
    buttonNode,
    buttonLine === null || !editor ? null : lineEndOf(editor, buttonLine),
    fittingLine === null ? BELOW_OR_ABOVE : AT_LINE_END,
    true,
  );
  useContentWidget(
    editor,
    'rb.explain.popover',
    popoverNode,
    open?.position ?? null,
    BELOW_OR_ABOVE,
    false,
  );
  useEffect(() => {
    if (open && editor)
      popoverNode.style.setProperty(
        '--explain-max',
        `${Math.max(240, editor.getLayoutInfo().contentWidth - 24)}px`,
      );
  }, [open, editor, popoverNode]);

  // Focus the popover when it opens, so Esc and Tab work there.
  useEffect(() => {
    if (open)
      popoverNode.querySelector<HTMLElement>('[role=dialog]')?.focus({ preventScroll: true });
  }, [open, popoverNode]);

  if (!editor) return null;
  return (
    <>
      {createPortal(
        <span className="explain-actions">
          <button
            type="button"
            className="explain-button"
            aria-label="Explain selection"
            title="Explain this code"
            onClick={() => {
              if (!selection) return;
              setOpen(selection);
              focus.explainStarted(); // a new Explain replaces the way back (#68)
            }}
          >
            ?
          </button>
          <button
            type="button"
            className="explain-comment"
            title="Comment on these lines"
            onClick={() => {
              if (!selection) return;
              onComment(selection.range);
              setTimeout(
                () =>
                  editor
                    .getContainerDomNode()
                    .closest('.code-file')
                    ?.querySelector<HTMLTextAreaElement>(':scope .comment-form-label textarea')
                    ?.focus(),
                0,
              );
            }}
          >
            Comment
          </button>
        </span>,
        buttonNode,
      )}
      {open &&
        createPortal(
          <ExplainPanel
            key={`${open.range.line}-${open.range.endLine}`}
            sessionId={sessionId}
            path={path}
            range={open.range}
            onClose={close}
            jump={jump}
          />,
          popoverNode,
        )}
    </>
  );
}
const lineEndOf = (editor: monaco.editor.ICodeEditor, lineNumber: number): monaco.IPosition => ({
  lineNumber,
  column: editor.getModel()?.getLineMaxColumn(lineNumber) ?? 1,
});

function lineWithRoomAtEnd(
  editor: monaco.editor.ICodeEditor,
  firstLine: number,
  lastLine: number,
): number | null {
  const lineCount = editor.getModel()?.getLineCount() ?? lastLine;
  const selected = Array.from({ length: lastLine - firstLine + 1 }, (_, i) => lastLine - i);
  const candidates = [...selected, firstLine - 1, lastLine + 1].filter(
    (line) => line >= 1 && line <= lineCount,
  );
  return candidates.find((line) => fitsAtLineEnd(editor, lineEndOf(editor, line))) ?? null;
}

function fitsAtLineEnd(editor: monaco.editor.ICodeEditor, lineEnd: monaco.IPosition): boolean {
  const at = editor.getScrolledVisiblePosition(lineEnd);
  const { contentLeft, contentWidth } = editor.getLayoutInfo();
  return (
    at !== null &&
    at.left >= contentLeft &&
    at.left + ACTIONS_WIDTH_PX <= contentLeft + contentWidth
  );
}

function useContentWidget(
  editor: monaco.editor.ICodeEditor | null,
  id: string,
  node: HTMLElement,
  position: monaco.IPosition | null,
  preference: monaco.editor.ContentWidgetPositionPreference[],
  suppressMouseDown: boolean,
) {
  const line = position?.lineNumber;
  const column = position?.column;
  useEffect(() => {
    if (!editor || line === undefined || column === undefined) return;
    const widget: monaco.editor.IContentWidget = {
      getId: () => id,
      getDomNode: () => node,
      getPosition: () => ({ position: { lineNumber: line, column }, preference }),
      suppressMouseDown, // the "?" click must not move the cursor or clear the selection
    };
    editor.addContentWidget(widget);
    return () => editor.removeContentWidget(widget);
  }, [editor, id, node, line, column, preference, suppressMouseDown]);
}
