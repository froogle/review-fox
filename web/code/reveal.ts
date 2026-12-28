import type * as monaco from 'monaco-editor';
import { useEffect } from 'react';

import type { Reveal } from '../sessionState/reviewFocus';
import { edgeMark } from './edgeMark';

export type RevealEditor = Pick<monaco.editor.ICodeEditor, 'revealLineNearTop' | 'setPosition'> & {
  createDecorationsCollection: (marks: monaco.editor.IModelDeltaDecoration[]) => {
    clear: () => void;
  };
};
export type RevealDiff = Pick<monaco.editor.IDiffEditor, 'getLineChanges' | 'onDidUpdateDiff'>;

export function useReveal(
  editor: RevealEditor | null,
  reveal: Reveal | null,
  diff?: RevealDiff | null,
): void {
  useEffect(() => {
    if (!editor || !reveal) return;
    editor.revealLineNearTop(reveal.line);
    editor.setPosition({ lineNumber: reveal.line, column: 1 });
    if (!diff || diff.getLineChanges()) return;
    const sub = diff.onDidUpdateDiff(() => {
      sub.dispose();
      editor.revealLineNearTop(reveal.line);
    });
    return () => sub.dispose();
  }, [editor, reveal, diff]);
  useEffect(() => {
    if (!editor || reveal?.from === undefined) return;
    const { line } = reveal;
    const mark = editor.createDecorationsCollection([
      {
        range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
        options: {
          isWholeLine: true,
          className: 'rb-link-target',
          linesDecorationsClassName: 'rb-link-target-gutter',
        },
      },
      edgeMark({ line, endLine: line, className: 'rb-link-target-top', edge: 'top' }),
      edgeMark({ line, endLine: line, className: 'rb-link-target-bottom', edge: 'bottom' }),
    ]);
    return () => mark.clear();
  }, [editor, reveal]);
}
