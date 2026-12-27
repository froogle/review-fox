import type { Draft } from '../api';
import type { KeptPreview, PreviewBasis } from '../sessionState/keptPreview';

const locationOf = (d: Draft) => [d.file, d.line, d.endLine, d.onDiff];

export const wouldBePosted = (d: Draft): boolean =>
  d.state === 'accepted' && (d.followUp !== null || !d.stale);

export const previewBasis = (
  drafts: Draft[],
  headSha: string,
  plain: boolean,
  polishMine: boolean,
): PreviewBasis => ({
  headSha,
  fingerprint: JSON.stringify({
    drafts: drafts
      .filter(wouldBePosted)
      .toSorted((a, b) => a.id - b.id)
      .map((d) => [d.id, d.body, d.suggestedFix, ...locationOf(d)]),
    polishMine: !plain && polishMine,
  }),
  locations: new Map(drafts.map((d) => [d.id, JSON.stringify(locationOf(d))])),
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
