import type { JSX } from 'react';

import type { Draft } from '../api';
import { type DraftsApi, where } from '../sessionState/draftQueue';
import { useReviewFocus } from '../sessionState/reviewFocus';
import { splitTitle } from './commentParts';
import { DraftControls } from './DraftControls';
import { ReviewCardHead } from './ReviewCard';
import { FollowUpThreadIfAny } from './ReviewThreadView';

// A follow-up (#23): your reply to pushback on one of your GitHub threads, shown with the thread
// (the reply it answers marked) and a link to it on GitHub. A comment on a whole file has no line.
// `inThread`: shown under its thread (#80), which already gives the place, link and comments.
export function FollowUpCard({
  draft: d,
  drafts,
  inThread = false,
}: {
  draft: Draft;
  drafts: DraftsApi;
  inThread?: boolean;
}): JSX.Element {
  // Current in the Follow-ups tab's review focus (#83), marked like the queue's current draft.
  const current = useReviewFocus().current === d.id;
  return (
    <li
      data-draft-id={d.id}
      tabIndex={-1}
      aria-current={current || undefined}
      className={`review-card draft-${d.state}${current ? ' current' : ''}`}
    >
      <ReviewCardHead
        badge={<span className="badge origin-follow-up">Follow-up</span>}
        title={splitTitle(d.body).title}
        state={d.state}
      />
      {!inThread && <FollowUpMeta draft={d} />}
      {!inThread && <FollowUpThreadIfAny thread={d.thread} />}
      <DraftControls draft={d} drafts={drafts} />
    </li>
  );
}

// Where a follow-up goes, who wrote it, and its thread on GitHub.
function FollowUpMeta({ draft: d }: { draft: Draft }) {
  const t = d.thread;
  return (
    <div className="review-card-meta">
      <span>{t && !t.missing && t.fileLevel ? `${d.file} (whole file)` : where(d.file, d)}</span>
      <span className="muted">{d.agentName ?? 'agent'}</span>
      {t && !t.missing && t.resolved && <span className="badge">resolved</span>}
      {t && !t.missing && (
        <a href={t.url} target="_blank" rel="noopener noreferrer">
          View thread on GitHub
        </a>
      )}
    </div>
  );
}
