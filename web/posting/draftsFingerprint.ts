import type { Draft } from '../api';

const isPosted = (d: Draft) => d.state === 'accepted' && (d.followUp !== null || !d.stale);

export const draftsFingerprint = (drafts: Draft[], plain: boolean, polishMine: boolean): string =>
  JSON.stringify({
    drafts: drafts
      .filter(isPosted)
      .toSorted((a, b) => a.id - b.id)
      .map((d) => [d.id, d.body, d.suggestedFix, d.file, d.line, d.endLine, d.onDiff]),
    polishMine: !plain && polishMine,
  });
