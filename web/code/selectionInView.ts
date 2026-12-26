import { useEffect, useRef } from 'react';

import type { LineRange } from '../api';

export interface SelectionInViewEditor {
  onDidLayoutChange(listener: () => void): { dispose(): void };
  getVisibleRanges(): { startLineNumber: number; endLineNumber: number }[];
  revealLines(start: number, end: number, scrollType?: number): void;
  getModel(): { getLineCount(): number } | null;
}

const immediate = 1;

function bringIntoView(editor: SelectionInViewEditor, line: number, endLine: number): void {
  const last = Math.min(endLine + 3, editor.getModel()?.getLineCount() ?? endLine);
  if (inView(editor, line, last)) return;
  editor.revealLines(line, last, immediate);
}

function inView(editor: SelectionInViewEditor, start: number, end: number): boolean {
  const ranges = editor.getVisibleRanges();
  const first = ranges.at(0);
  const last = ranges.at(-1);
  if (!first || !last) return false;
  return start >= first.startLineNumber && end <= last.endLineNumber;
}

export function useSelectionInView(
  editor: SelectionInViewEditor | null,
  commenting: LineRange | null,
  fitted: boolean,
): void {
  const line = commenting?.line;
  const endLine = commenting?.endLine;
  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = !wasOpen.current;
    wasOpen.current = line !== undefined;
    if (fitted || !editor || line === undefined || endLine === undefined) return;
    if (!opening) {
      bringIntoView(editor, line, endLine);
      return;
    }
    const sub = editor.onDidLayoutChange(() => {
      sub.dispose();
      bringIntoView(editor, line, endLine);
    });
    return () => sub.dispose();
  }, [editor, line, endLine, fitted]);
}
