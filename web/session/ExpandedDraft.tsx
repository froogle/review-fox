import type { JSX } from 'react';

import type { Draft } from '../api';
import { DraftDiagram } from '../diagram/DraftDiagram';
import type { Expanded } from '../sessionState/reviewFocus';

// The body under the expanded draft (#80, #81): its code, or the part of the map around its file.
// `drafts`: every draft, the suppressed ones too, for the map's finding badges.
export function ExpandedDraft({
  draft,
  show,
  drafts,
}: {
  draft: Draft;
  show: Expanded['show'];
  drafts: Draft[];
}): JSX.Element | null {
  if (show === 'diagram') return <DraftDiagram draft={draft} drafts={drafts} />;
  return null; // the code under a draft: #80
}
