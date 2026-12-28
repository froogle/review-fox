import type { LineRange } from '../api';

const PADDING_RUN = /\S {20}/;

const linesIn = (text: string, range: LineRange) =>
  text
    .split('\n')
    .slice(range.line - 1, range.endLine)
    .join('\n');

export const hasPaddingRun = (text: string, range?: LineRange): boolean =>
  PADDING_RUN.test(range ? linesIn(text, range) : text);
