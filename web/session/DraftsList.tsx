import { type JSX, useState } from 'react';

import { ReviewFinished, ReviewProgress } from '../agents/ReviewProgress';
import type { ReviewThreadList, Session } from '../api';
import { joinTitle, splitTitle } from '../drafts/commentParts';
import { draftCardIn, DraftQueue } from '../drafts/DraftQueue';
import {
  type DraftsTab,
  DraftsTabs,
  hasFollowUpsTab,
  listedFollowUps,
  useFollowUpsFocus,
} from '../drafts/FollowUpsTab';
import { PostReview } from '../posting/PostReview';
import { type LostEdit, useLostDraftEdits } from '../sessionState/draftEdits';
import { type DraftsApi, where } from '../sessionState/draftQueue';
import type { ReviewFocus } from '../sessionState/reviewFocus';
import { isActive, useSessionEvents } from '../sessionState/sessionEvents';
import { keyIsTaken } from '../sessionState/shortcuts';
import { baseName } from '../ui/baseName';
import { ExportReview } from './LocalSession';

function LostDraftEdits() {
  const { lost, dismiss } = useLostDraftEdits();
  return lost.map(({ draft, edit }: LostEdit) => (
    <div key={draft.id} role="status" className="stack">
      <p>
        Your unsaved edit to “{splitTitle(draft.body).title ?? where(draft.file, draft)}” was lost:
        {draft.state === 'suppressed'
          ? ' the draft was set aside as a repeat.'
          : ' the draft was removed.'}
      </p>
      <textarea readOnly aria-label="Lost edit" value={joinTitle(edit.title, edit.rest)} />
      {edit.fix !== undefined && edit.fix !== (draft.suggestedFix ?? '') && (
        <textarea readOnly aria-label="Lost suggested fix" value={edit.fix} />
      )}
      <button type="button" onClick={() => dismiss(draft.id)}>
        Dismiss
      </button>
    </div>
  ));
}

export function DraftsList({
  hidden,
  session,
  drafts,
  focus,
  threads,
  onThreads,
}: {
  hidden: boolean;
  session: Session;
  drafts: DraftsApi;
  focus: ReviewFocus;
  threads: ReviewThreadList | null;
  onThreads: (list: ReviewThreadList) => void;
}): JSX.Element {
  const [tab, setTab] = useState<DraftsTab>('drafts');
  const tabbed = hasFollowUpsTab(threads);
  if (!tabbed && tab !== 'drafts') setTab('drafts');
  const followUpsFocus = useFollowUpsFocus(
    focus,
    tabbed ? listedFollowUps(threads, drafts) : [],
    drafts,
  );
  const keysFocus = tabbed && tab === 'follow-ups' ? followUpsFocus : focus;

  function onDraftsKey(e: React.KeyboardEvent<HTMLElement>) {
    if (!['a', 'd', 'j', 'k'].includes(e.key) || keyIsTaken(e)) return;
    e.preventDefault();
    if (e.key === 'j') {
      keysFocus.next();
      return;
    }
    if (e.key === 'k') {
      keysFocus.prev();
      return;
    }
    const id = keysFocus.current;
    const card = id === null ? undefined : draftCardIn(e.currentTarget, id);
    card
      ?.querySelector<HTMLButtonElement>(
        e.key === 'a' ? 'button[data-action="accept"]' : 'button[data-action="discard"]',
      )
      ?.click();
  }

  const [notices, setNotices] = useState<string[]>([]);
  const { runs } = useSessionEvents();
  const reviewing = runs !== null && runs.some(isActive) && drafts.drafts.length === 0;

  return (
    <section className="session-drafts" aria-label="Drafts" hidden={hidden} onKeyDown={onDraftsKey}>
      <div className="session-drafts-body">
        <LostDraftEdits />
        {notices.map((n, i) => (
          <p key={i} role="status">
            {n}
          </p>
        ))}
        {tabbed ? (
          <DraftsTabs
            drafts={drafts}
            list={threads}
            actions={{
              sessionId: session.id,
              onThreads,
              onNotice: (n) => setNotices((ns) => [...ns, n]),
            }}
            tab={tab}
            onTab={setTab}
            followUpsFocus={followUpsFocus}
          />
        ) : (
          <DraftQueue drafts={drafts} />
        )}
        {reviewing && <ReviewProgress runs={runs} />}
      </div>
      <footer className="session-drafts-footer">
        <ReviewFinished
          runs={runs}
          drafts={drafts.loaded ? drafts.drafts.filter((d) => d.origin === 'agent').length : null}
        />
        {session.kind === 'local' ? (
          <ExportReview
            sessionId={session.id}
            fileName={`review-${baseName(session.repo)}-local-${session.id}.md`}
          />
        ) : (
          <PostReview
            sessionId={session.id}
            headSha={session.headSha}
            drafts={[...drafts.drafts, ...drafts.followUps]}
            reloadDrafts={drafts.reload}
          />
        )}
      </footer>
    </section>
  );
}
