import * as monaco from 'monaco-editor';
import { useEffect } from 'react';

import type { LineRange } from '../api';
import { lastShown } from './fitRows';

export const fittedOptions = (
  fit: LineRange | null,
  wrap: 'on' | 'off',
): Pick<monaco.editor.IEditorOptions, 'wordWrap' | 'scrollbar'> => ({
  wordWrap: wrap,
  scrollbar: { alwaysConsumeMouseWheel: !fit },
});

export function useFitLines(
  editor: monaco.editor.ICodeEditor | null,
  fit: LineRange | null,
  onHeight: (px: number) => void,
  diff?: monaco.editor.IDiffEditor | null,
): void {
  useEffect(() => {
    if (!editor || !fit) return;
    const show = () => {
      const lines = editor.getModel()?.getLineCount() ?? fit.endLine;
      const top = editor.getTopForLineNumber(fit.line);
      const row = editor.getOption(monaco.editor.EditorOption.lineHeight);
      const tall = (n: number) => editor.getBottomForLineNumber(n) - top;
      const last = lastShown(Math.min(fit.endLine, lines), lines, tall, row);
      onHeight(tall(last));
      editor.setScrollTop(top);
    };
    show();
    const subs = [
      editor.onDidContentSizeChange(show),
      ...(diff ? [diff.onDidUpdateDiff(show)] : []),
    ];
    return () => {
      for (const s of subs) s.dispose();
    };
  }, [editor, fit, onHeight, diff]);
}
