import type { LineRange } from '../api';

export const where = (file: string, { line, endLine }: LineRange): string =>
  endLine === line ? `${file}:${line}` : `${file}:${line}–${endLine}`;
