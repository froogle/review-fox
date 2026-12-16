import { type JSX, type ReactNode, useEffect, useRef } from 'react';

import type { Draft } from '../api';
import { type DraftsApi, postableCount, queueOrder, where } from '../sessionState/draftQueue';
import { useReviewFocus } from '../sessionState/reviewFocus';
import { useSessionWords } from '../sessionState/sessionWords';
import { prefersReducedMotion } from '../ui/prefersReducedMotion';
import { useAction } from '../ui/useAction';
import { DraftBadge, DraftCard } from './DraftCard';
import { Fold } from './Fold';
import { FollowUpCard } from './FollowUpCard';
import { ReviewCardHead, splitTitle } from './ReviewCard';
import { firstLine } from './ReviewThreadView';

// What shows under the expanded draft: its code or its diagram, which the session puts together.
export type ExpandedBody = (draft: Draft) => ReactNode;

// The first card of the draft under root, matched by its data-draft-id.
export function draftCardIn(root: ParentNode, id: number): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>('[data-draft-id]')].find(
    (card) => card.dataset['draftId'] === String(id),
  );
}

// Undecided suggestions first (blockers first), then your own drafts; decided suggestions are
// folded away under "Decided (N)" (#41), and drafts already posted under "Posted (N)" (#20). The current draft (spec §9 selection sync) is
// highlighted and scrolled into view whenever it changes. `followUps`: the follow-ups its own
// section shows (default all; the Drafts tab leaves out those listed on the Follow-ups tab, #80).
// `count`: whether it shows the publish count (the tabs show it above themselves instead, #80).
// Clicking a draft expands it, or closes it when it is expanded (#80); `expandedBody` is what
// shows under it.
export function DraftQueue({
  drafts,
  followUps = drafts.followUps,
  count = true,
  expandedBody,
}: {
  drafts: DraftsApi;
  followUps?: Draft[];
  count?: boolean;
  expandedBody?: ExpandedBody | undefined;
}): JSX.Element {
  const { current, expanded, expand } = useReviewFocus();
  const { undecided, yours, decided, posted } = queueOrder(drafts.drafts);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (current === null || !panel.current) return;
    draftCardIn(panel.current, current)?.scrollIntoView({
      block: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [current]);
  const card = (d: Draft) => (
    <DraftCard
      key={d.id}
      draft={d}
      drafts={drafts}
      current={d.id === current}
      onSelect={(x) =>
        expand(
          expanded?.draftId === x.id && expanded.show === 'code'
            ? null
            : { draftId: x.id, show: 'code' },
        )
      }
      below={expanded?.draftId === d.id && expandedBody?.(d)}
    />
  );
  return (
    <section ref={panel} className="panel">
      <h2>Drafts</h2>
      {count && <PublishCount drafts={drafts} />}
      {drafts.loadError !== null && (
        <p role="alert">Could not load the drafts: {drafts.loadError}</p>
      )}
      {undecided.length === 0 && decided.length > 0 && (
        <p role="status" className="all-reviewed">
          All suggestions reviewed
        </p>
      )}
      <ul aria-label="Draft queue" className="rows review-cards">
        {undecided.map(card)}
        {yours.map(card)}
      </ul>
      {followUps.length > 0 && (
        // Replies to pushback on your GitHub threads (#23): not on a diff line; posted as replies (#24).
        <section aria-label={`Follow-ups (${followUps.length})`} className="stack">
          <h3>Follow-ups ({followUps.length})</h3>
          <ul aria-label="Follow-ups" className="rows review-cards">
            {followUps.map((d) => (
              <FollowUpCard key={d.id} draft={d} drafts={drafts} />
            ))}
          </ul>
        </section>
      )}
      {decided.length > 0 && (
        <Fold label={`Decided (${decided.length})`} open={decided.some((d) => d.id === current)}>
          <ul aria-label="Decided drafts" className="rows review-cards">
            {decided.map(card)}
          </ul>
        </Fold>
      )}
      {posted.length > 0 && (
        <Fold label={`Posted (${posted.length})`} open={posted.some((d) => d.id === current)}>
          <ul aria-label="Posted drafts" className="rows review-cards">
            {posted.map(card)}
          </ul>
        </Fold>
      )}
      {drafts.suppressed.length > 0 && (
        // Repeats of prior issues (#22), each beside what it repeats. Never opens by itself.
        <Fold label={`${drafts.suppressed.length} suppressed`}>
          <ul aria-label="Suppressed drafts" className="rows review-cards">
            {drafts.suppressed.map((d) => (
              <SuppressedDraft key={d.id} draft={d} restore={drafts.restore} />
            ))}
          </ul>
        </Fold>
      )}
    </section>
  );
}

// How many of the drafts will go out with the next review. Follow-ups are posted too (#24), so
// they count with the drafts.
export function PublishCount({ drafts }: { drafts: DraftsApi }): JSX.Element {
  const counted = [...drafts.drafts, ...drafts.followUps];
  const words = useSessionWords();
  return (
    <p className="muted">
      {postableCount(counted)} of {counted.filter((d) => d.state !== 'posted').length} drafts will
      be {words.published}
    </p>
  );
}

// A finding the matching agent judged a repeat (#22), beside what it repeats, with Restore. One
// dismissed before (#72), a repeat of a draft the user discarded, has no Restore.
function SuppressedDraft({
  draft: d,
  restore,
}: {
  draft: Draft;
  restore: (id: number) => Promise<void>;
}): JSX.Element {
  const { error, run } = useAction(() => restore(d.id));
  const title = splitTitle(d.body).title ?? firstLine(d.body);
  const sev = d.severity ? ` sev-${d.severity}` : '';
  return (
    <li className={`review-card draft-suppressed${sev}`}>
      <ReviewCardHead badge={<DraftBadge draft={d} />} title={title} state={d.state} />
      <div className="review-card-meta">
        <span>{where(d.file, d)}</span>
        <span className="muted">{d.agentName ?? 'agent'}</span>
      </div>
      <p>
        <span className="muted">{d.dismissedBefore ? 'Dismissed before: ' : 'Duplicate of '}</span>
        <DuplicateTarget draft={d} />
      </p>
      {!d.dismissedBefore && (
        <button className="btn-subtle" onClick={() => void run()}>
          Restore
        </button>
      )}
      {error !== null && <p role="alert">Could not restore: {error}</p>}
    </li>
  );
}

// What a suppressed draft repeats: a prior draft, a GitHub thread's root comment, or one gone.
function DuplicateTarget({ draft: d }: { draft: Draft }): JSX.Element {
  const of = d.duplicateOf;
  if (!of || of.kind === 'missing')
    return of?.what === 'thread' ? (
      <span>a GitHub thread no longer on the PR</span>
    ) : (
      <span>a draft that has since been deleted</span>
    );
  if (of.kind === 'thread')
    return (
      <span>
        <a href={of.url} target="_blank" rel="noreferrer">
          GitHub thread
        </a>{' '}
        on {where(of.path, { line: of.startLine ?? of.line, endLine: of.line })} by {of.author}:{' '}
        {firstLine(of.body)}
      </span>
    );
  return (
    <span>
      {where(of.file, of)} <span className="badge">{of.state}</span>{' '}
      {splitTitle(of.body).title ?? firstLine(of.body)}
      {of.earlierSession && <span className="muted"> (earlier session)</span>}
    </span>
  );
}
