import type { JSX } from 'react';

import type { ChangedFile, Draft, ReviewThread } from '../api';
import { DraftCode } from '../code/DraftCode';
import { DraftDiagram } from '../diagram/DraftDiagram';
import type { DraftsApi } from '../sessionState/draftQueue';
import { type Expanded, useReviewFocus } from '../sessionState/reviewFocus';
import { nodeTarget } from './openNode';

export function ExpandedDraft({
  draft,
  show,
  drafts,
  badgeDrafts,
  sessionId,
  files,
  threads,
}: {
  draft: Draft;
  show: Expanded['show'];
  drafts: DraftsApi;
  badgeDrafts: Draft[];
  sessionId: number;
  files: ChangedFile[];
  threads: ReviewThread[];
}): JSX.Element {
  const { openFull } = useReviewFocus();
  if (show === 'diagram')
    return (
      <DraftDiagram
        draft={draft}
        drafts={badgeDrafts}
        onOpen={(node) => openFull(nodeTarget(node, files))}
      />
    );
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
