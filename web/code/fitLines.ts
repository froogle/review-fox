import * as monaco from 'monaco-editor';
import { useCallback, useEffect, useState } from 'react';

import type { LineRange } from '../api';
import { lastShown } from './fitRows';

export const fittedOptions = (
  fit: LineRange | null,
  wrap: 'on' | 'off',
): Pick<monaco.editor.IEditorOptions, 'wordWrap' | 'scrollbar'> => ({
  wordWrap: wrap,
  scrollbar: { alwaysConsumeMouseWheel: !fit },
});

const scrollbarRoom = (editor: monaco.editor.ICodeEditor): number =>
  editor.getOption(monaco.editor.EditorOption.wordWrap) === 'off'
    ? editor.getLayoutInfo().horizontalScrollbarHeight
    : 0;

export function useFitLines(
  editor: monaco.editor.ICodeEditor | null,
  fit: LineRange | null,
  onHeight: (px: number) => void,
  onLast: (last: number) => void,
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
      onHeight(tall(last) + scrollbarRoom(editor));
      onLast(last);
      editor.setScrollTop(top);
    };
    show();
    const subs = [
      editor.onDidContentSizeChange(show),
      editor.onDidChangeConfiguration(show),
      ...(diff ? [diff.onDidUpdateDiff(show)] : []),
    ];
    return () => {
      for (const s of subs) s.dispose();
    };
  }, [editor, fit, onHeight, onLast, diff]);
}

export function useShownLines(fit: LineRange | null): [LineRange | null, (last: number) => void] {
  const [shown, setShown] = useState<{ fit: LineRange; last: number } | null>(null);
  const onLast = useCallback(
    (last: number) => {
      if (!fit) return;
      setShown((s) => (s?.fit === fit && s.last === last ? s : { fit, last }));
    },
    [fit],
  );
  if (!fit || shown?.fit !== fit) return [fit, onLast];
  return [{ line: fit.line, endLine: Math.max(fit.endLine, shown.last) }, onLast];
}
