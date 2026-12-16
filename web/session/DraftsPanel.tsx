import { type JSX, useState } from 'react';

import type { ChangedFile, Draft, ReviewThreadList, Session } from '../api';
import { draftCardIn, DraftQueue } from '../drafts/DraftQueue';
import {
  type DraftsTab,
  DraftsTabs,
  hasFollowUpsTab,
  listedFollowUps,
  useFollowUpsFocus,
} from '../drafts/FollowUpsTab';
import { PostReview } from '../posting/PostReview';
import type { DraftsApi } from '../sessionState/draftQueue';
import type { ReviewFocus } from '../sessionState/reviewFocus';
import { keyIsTaken } from '../sessionState/shortcuts';
import { baseName } from '../ui/baseName';
import { ExpandedDraft } from './ExpandedDraft';
import { ExportReview } from './LocalSession';

// The session's drafts list, in the main area (#78): the draft queue (split into Drafts and
// Follow-ups tabs when the PR has threads to answer, #80), with posting (or, for a local session,
// the export) in its footer. `threads`: the PR's review threads, null for a local session or
// until they load. `hidden`: the map or the code view is showing instead; it stays mounted.
export function DraftsPanel({
  hidden,
  session,
  files,
  drafts,
  focus,
  threads,
  onThreads,
}: {
  hidden: boolean;
  session: Session;
  files: ChangedFile[];
  drafts: DraftsApi;
  focus: ReviewFocus;
  threads: ReviewThreadList | null;
  onThreads: (list: ReviewThreadList) => void; // a thread action's refetched list (#81)
}): JSX.Element {
  const [tab, setTab] = useState<DraftsTab>('drafts');
  const tabbed = hasFollowUpsTab(threads);
  if (!tabbed && tab !== 'drafts') setTab('drafts'); // tabs that come back open on Drafts
  const followUpsFocus = useFollowUpsFocus(
    focus,
    tabbed ? listedFollowUps(threads, drafts) : [],
    drafts.setState,
  );
  const keysFocus = tabbed && tab === 'follow-ups' ? followUpsFocus : focus;

  // With focus in the drafts list (not typing): j / k next / previous draft, a / d accept /
  // discard the current one (through its own buttons, so the spinner and errors show) (#41), on
  // the open tab (#83).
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

  // Under the expanded draft (#80).
  const expandedBody = (d: Draft) => (
    <ExpandedDraft
      draft={d}
      sessionId={session.id}
      files={files}
      threads={threads?.threads ?? []}
      drafts={drafts}
    />
  );

  // Warnings from threads that have left the list (#82); kept here, as the tabs may go with them.
  const [notices, setNotices] = useState<string[]>([]);

  return (
    <section className="session-drafts" aria-label="Drafts" hidden={hidden} onKeyDown={onDraftsKey}>
      <div className="session-drafts-body">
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
            expandedBody={expandedBody}
          />
        ) : (
          <DraftQueue drafts={drafts} expandedBody={expandedBody} />
        )}
      </div>
      <footer className="session-drafts-footer">
        {session.kind === 'local' ? (
          <ExportReview
            sessionId={session.id}
            fileName={`review-${baseName(session.repo)}-local-${session.id}.md`}
          />
        ) : (
          <PostReview sessionId={session.id} onPosted={drafts.reload} />
        )}
      </footer>
    </section>
  );
}
