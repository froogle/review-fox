import type { JSX } from 'react';

import type { ChangedFile, Draft, ReviewThread } from '../api';
import { DraftCode } from '../code/DraftCode';
import { DraftDiagram } from '../diagram/DraftDiagram';
import type { DraftsApi } from '../sessionState/draftQueue';
import type { Expanded } from '../sessionState/reviewFocus';

// The body under the expanded draft (#80, #81): its code, or the part of the map around its file.
// `drafts`: every draft, the suppressed ones too, for the map's finding badges; `api`: the drafts,
// to add and decide them from the code.
export function ExpandedDraft({
  draft,
  show,
  drafts,
  sessionId,
  files,
  threads,
  api,
}: {
  draft: Draft;
  show: Expanded['show'];
  drafts: Draft[];
  sessionId: number;
  files: ChangedFile[];
  threads: ReviewThread[];
  api: DraftsApi;
}): JSX.Element {
  if (show === 'diagram') return <DraftDiagram draft={draft} drafts={drafts} />;
  return (
    <DraftCode draft={draft} sessionId={sessionId} files={files} threads={threads} drafts={api} />
  );
}
