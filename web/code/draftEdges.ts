import type { Draft } from '../api';
import type { EdgeMark } from './edgeMark';

export function draftEdges(
  drafts: Pick<Draft, 'id' | 'line' | 'endLine' | 'onDiff'>[],
  currentDraftId: number | null,
): EdgeMark[] {
  return drafts.flatMap((d): EdgeMark[] => {
    const current = d.id === currentDraftId ? ' rb-draft-current' : '';
    const base = `${d.onDiff ? 'rb-draft-on' : 'rb-draft-off'}${current}`;
    return [
      { line: d.line, endLine: d.endLine, className: `${base} rb-draft-sides`, edge: 'sides' },
      { line: d.line, endLine: d.line, className: `${base} rb-draft-top`, edge: 'top' },
      { line: d.endLine, endLine: d.endLine, className: `${base} rb-draft-bottom`, edge: 'bottom' },
    ];
  });
}
