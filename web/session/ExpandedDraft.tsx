import type { JSX } from 'react';

import type { ChangedFile, Draft, ReviewThread } from '../api';
import { DraftCode } from '../code/DraftCode';
import type { DraftsApi } from '../sessionState/draftQueue';
import { useReviewFocus } from '../sessionState/reviewFocus';

// What shows under the expanded draft (#80, #81): its code, or the part of the map around it.
export function ExpandedDraft({
  draft,
  sessionId,
  files,
  threads,
  drafts,
}: {
  draft: Draft;
  sessionId: number;
  files: ChangedFile[];
  threads: ReviewThread[];
  drafts: DraftsApi;
}): JSX.Element | null {
  const { expanded } = useReviewFocus();
  if (expanded?.show !== 'code') return null;
  return (
    <DraftCode
      draft={draft}
      sessionId={sessionId}
      files={files}
      threads={threads}
      drafts={drafts}
    />
  );
}
