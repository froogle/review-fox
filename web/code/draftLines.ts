import './draftLines.css';

import * as monaco from 'monaco-editor';
import { useEffect, useEffectEvent } from 'react';

import type { Draft, LineRange } from '../api';
import { linesOf } from '../ask/explainWidget';
import { draftEdges } from './draftEdges';

export function useDraftLines(
  editor: monaco.editor.ICodeEditor | null,
  drafts: Draft[],
  onSelectLines: (range: LineRange) => void,
  currentDraftId: number | null,
  onSelectDraft: (id: number) => void,
): void {
  // A click on a draft's lines (text or gutter mark) selects that draft; the innermost one wins.
  const onClickLine = useEffectEvent((line: number) => {
    const hit = drafts
      .filter((d) => d.line <= line && line <= d.endLine)
      .toSorted((a, b) => a.endLine - a.line - (b.endLine - b.line))[0];
    if (hit) onSelectDraft(hit.id);
  });
  const onSelect = useEffectEvent(onSelectLines);
  useEffect(() => {
    if (!editor) return;
    let press: AbortController | null = null;
    let pressSelected = false;
    const endPress = () => {
      press?.abort();
      press = null;
    };
    const release = () => {
      endPress();
      const sel = editor.getSelection();
      if (pressSelected && sel && !sel.isEmpty()) onSelect(linesOf(sel));
    };
    const startPress = () => {
      endPress();
      press = new AbortController();
      pressSelected = false;
      window.addEventListener('mouseup', release, { signal: press.signal });
      window.addEventListener('blur', endPress, { signal: press.signal });
    };
    const dom = editor.getDomNode();
    dom?.addEventListener('mousedown', startPress, { capture: true });
    const down = editor.onMouseDown((e) => {
      const line = e.target.position?.lineNumber;
      if (line === undefined) return;
      onClickLine(line);
      const pickedEmptyLine =
        e.target.type === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS &&
        editor.getSelection()?.isEmpty() === true;
      if (pickedEmptyLine) onSelect({ line, endLine: line });
    });
    const selected = editor.onDidChangeCursorSelection((e) => {
      // Only the user's clicks/selections, not cursor resets when the model changes.
      if (e.source !== 'mouse' && e.source !== 'keyboard') return;
      if (press && e.source === 'mouse') {
        pressSelected = true;
        return;
      }
      if (e.selection.isEmpty()) return;
      onSelect(linesOf(e.selection));
    });
    return () => {
      endPress();
      dom?.removeEventListener('mousedown', startPress, { capture: true });
      down.dispose();
      selected.dispose();
    };
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    // One decoration per draft carries its gutter bar and hover (so the note shows once); the
    // outline's edges are separate decorations.
    const decorations = editor.createDecorationsCollection([
      ...drafts.map((d) => ({
        range: new monaco.Range(d.line, 1, d.endLine, 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: d.onDiff ? 'rb-draft-on-gutter' : 'rb-draft-off-gutter',
          hoverMessage: { value: d.body },
        },
      })),
      ...draftEdges(drafts, currentDraftId).map((e) => ({
        range: new monaco.Range(e.line, 1, e.endLine, 1),
        options: { isWholeLine: true, className: e.className },
      })),
    ]);
    return () => decorations.clear();
  }, [editor, drafts, currentDraftId]);
}
