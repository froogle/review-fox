import type * as monaco from 'monaco-editor';

import type { LineRange } from '../api';

const PADDING_RUN = /\S {20}/;

const linesIn = (text: string, range: LineRange) =>
  text
    .split('\n')
    .slice(range.line - 1, range.endLine)
    .join('\n');

export const hasPaddingRun = (text: string, range?: LineRange): boolean =>
  PADDING_RUN.test(range ? linesIn(text, range) : text);

export interface WrapInput {
  head: string;
  base: string | null;
  fit: LineRange | null;
  changes: monaco.editor.ILineChange[] | null;
}

const touchesFit = (change: monaco.editor.ILineChange, fit: LineRange) => {
  const end = Math.max(change.modifiedEndLineNumber, change.modifiedStartLineNumber);
  return change.modifiedStartLineNumber <= fit.endLine && end >= fit.line;
};

const baseLines = (change: monaco.editor.ILineChange): LineRange => ({
  line: change.originalStartLineNumber,
  endLine: change.originalEndLineNumber,
});

const isPadded = ({ head, base, fit, changes }: WrapInput) => {
  if (!fit) return hasPaddingRun(head) || (base !== null && hasPaddingRun(base));
  if (hasPaddingRun(head, fit)) return true;
  if (base === null || !changes) return false;
  return changes.some(
    (change) => touchesFit(change, fit) && hasPaddingRun(base, baseLines(change)),
  );
};

export const wrapFor = (input: WrapInput): 'on' | 'off' => (isPadded(input) ? 'off' : 'on');
