import type { Draft } from '../api';
import type { KeptPreview, PreviewBasis } from '../sessionState/keptPreview';

const isPosted = (d: Draft) => d.state === 'accepted' && (d.followUp !== null || !d.stale);

export const previewBasis = (
  drafts: Draft[],
  headSha: string,
  plain: boolean,
  polishMine: boolean,
): PreviewBasis => ({
  headSha,
  fingerprint: JSON.stringify({
    drafts: drafts
      .filter(isPosted)
      .toSorted((a, b) => a.id - b.id)
      .map((d) => [d.id, d.body, d.suggestedFix, d.file, d.line, d.endLine, d.onDiff]),
    polishMine: !plain && polishMine,
  }),
  locations: new Map(
    drafts.map((d) => [d.id, JSON.stringify([d.file, d.line, d.endLine, d.onDiff])]),
  ),
});

export type Staleness = 'moved' | 'changed' | null;

export function staleness(kept: KeptPreview, now: PreviewBasis): Staleness {
  const { basis, preview } = kept;
  const previewed = [...preview.comments.flatMap((c) => c.draftIds), ...preview.summaryDraftIds];
  const movedDraft = previewed.some((id) => {
    const was = basis.locations.get(id);
    const is = now.locations.get(id);
    return was !== undefined && is !== undefined && was !== is;
  });
  if (movedDraft || basis.headSha !== now.headSha) return 'moved';
  return basis.fingerprint === now.fingerprint ? null : 'changed';
}
