import './draftLines.css';

import * as monaco from 'monaco-editor';
import { useEffect, useEffectEvent } from 'react';

import type { Draft, LineRange } from '../api';
import { linesOf } from '../ask/explainWidget';
import { draftEdges } from './draftEdges';

// Head-side draft support for the diff editor's head side (or the read-only code editor):
// outlines each draft's lines (on-diff vs off-diff, the current draft stronger) and reports the
// lines the user clicks or selects, and the draft under a click.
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
  useEffect(() => {
    if (!editor) return;
    const sub = editor.onMouseDown((e) => {
      const line = e.target.position?.lineNumber;
      if (line !== undefined) onClickLine(line);
    });
    return () => sub.dispose();
  }, [editor]);

  const onSelect = useEffectEvent(onSelectLines);
  useEffect(() => {
    if (!editor) return;
    const sub = editor.onDidChangeCursorSelection((e) => {
      // Only the user's clicks/selections, not cursor resets when the model changes.
      if (e.source !== 'mouse' && e.source !== 'keyboard') return;
      onSelect(linesOf(e.selection));
    });
    return () => sub.dispose();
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
