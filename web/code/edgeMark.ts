import type * as monaco from 'monaco-editor';

export type EdgeMark = {
  line: number;
  endLine: number;
  className: string;
  edge: 'sides' | 'top' | 'bottom';
};

function at(line: number, column: number): monaco.IRange {
  return { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column };
}

export function edgeMark({
  line,
  endLine,
  className,
  edge,
}: EdgeMark): monaco.editor.IModelDeltaDecoration {
  if (edge === 'sides') {
    return {
      range: { startLineNumber: line, startColumn: 1, endLineNumber: endLine, endColumn: 1 },
      options: { isWholeLine: true, className },
    };
  }
  const range = edge === 'top' ? at(line, 1) : at(endLine, Number.MAX_SAFE_INTEGER);
  return { range, options: { className, showIfCollapsed: true } };
}
