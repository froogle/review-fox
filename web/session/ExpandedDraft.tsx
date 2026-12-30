import type { JSX } from 'react';

import type { ChangedFile, Draft, ReviewThread } from '../api';
import { ChatThread } from '../ask/ChatThread';
import type { ChatTurns } from '../ask/chatTurns';
import { DraftCode } from '../code/DraftCode';
import { DraftDiagram } from '../diagram/DraftDiagram';
import { splitTitle } from '../drafts/commentParts';
import { type DraftsApi, where } from '../sessionState/draftQueue';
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
  chat,
}: {
  draft: Draft;
  show: Expanded['show'];
  drafts: DraftsApi;
  badgeDrafts: Draft[];
  sessionId: number;
  files: ChangedFile[];
  threads: ReviewThread[];
  chat: ChatTurns;
}): JSX.Element {
  const { openFull } = useReviewFocus();
  if (show === 'chat')
    return (
      <ChatThread
        threadKey={String(draft.id)}
        label={splitTitle(draft.body).title ?? where(draft.file, draft)}
        placeholder="Is this needed? What breaks if I ignore it? Is there a simpler fix?"
        chat={chat}
      />
    );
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
