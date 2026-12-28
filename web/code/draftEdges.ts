import type { Draft } from '../api';

export type DraftEdge = {
  line: number;
  endLine: number;
  className: string;
  edge: 'sides' | 'top' | 'bottom';
};

export function draftEdges(
  drafts: Pick<Draft, 'id' | 'line' | 'endLine' | 'onDiff'>[],
  currentDraftId: number | null,
): DraftEdge[] {
  return drafts.flatMap((d): DraftEdge[] => {
    const current = d.id === currentDraftId ? ' rb-draft-current' : '';
    const base = `${d.onDiff ? 'rb-draft-on' : 'rb-draft-off'}${current}`;
    return [
      { line: d.line, endLine: d.endLine, className: `${base} rb-draft-sides`, edge: 'sides' },
      { line: d.line, endLine: d.line, className: `${base} rb-draft-top`, edge: 'top' },
      { line: d.endLine, endLine: d.endLine, className: `${base} rb-draft-bottom`, edge: 'bottom' },
    ];
  });
}
