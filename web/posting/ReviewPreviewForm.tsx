import { type JSX, type ReactNode, useId, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { FOX_CARRY } from '../../shared/foxSprites';
import {
  DRAFTS_CHANGED_SINCE_PREVIEW,
  isEmptyReview,
  NOTHING_TO_POST,
  OWN_PR_REFUSED,
  reviewBody,
} from '../../shared/review';
import {
  ApiError,
  type PostedReview,
  postJson,
  type PreviewComment,
  type PreviewFollowUp,
  type ReviewEvent,
  type ReviewPreview,
} from '../api';
import { FollowUpThreadIfAny } from '../drafts/ReviewThreadView';
import { where } from '../sessionState/draftQueue';
import type { KeptPreview } from '../sessionState/keptPreview';
import { Fox } from '../ui/Fox';
import { Markdown } from '../ui/Markdown';
import { Spinner } from '../ui/Spinner';
import { MarkdownField } from './MarkdownField';
import type { Staleness } from './previewBasis';

const EVENTS: { value: ReviewEvent; label: string }[] = [
  { value: 'COMMENT', label: 'Comment' },
  { value: 'REQUEST_CHANGES', label: 'Request changes' },
  { value: 'APPROVE', label: 'Approve' },
];

export function RunningNotice({ running }: { running: boolean }): ReactNode {
  return (
    running && (
      <p role="status">The review is still running. Wait for it to finish before posting.</p>
    )
  );
}

export function ReviewPreviewForm({
  sessionId,
  kept: { preview, previous, body, comments, event, another, summaryKept },
  staleness,
  onRebuild,
  onChange,
  reviewStillRunning,
  onPosted,
  onPostFailed,
  onCancel,
}: {
  sessionId: number;
  kept: KeptPreview;
  staleness: Staleness;
  onRebuild: () => void;
  onChange: (change: Partial<KeptPreview>) => void;
  reviewStillRunning: boolean;
  onPosted: (review: PostedReview) => void;
  onPostFailed: (refused: boolean) => void;
  onCancel: () => void;
}): JSX.Element {
  const { posting, error, post } = usePosting(sessionId, onPosted, onPostFailed);
  const last = previous.at(-1);
  const threads = preview.followUps.map((f) => f.threadNodeId);
  const twoReplies = new Set(threads).size !== threads.length;
  const labelled = withLabels(comments);
  const emptyComment = labelled.find(({ comment }) => !comment.body.trim());
  const fullBody = reviewBody(body, preview.outsideDiff);
  const emptyReview = isEmptyReview({
    event,
    body: fullBody,
    comments,
    followUps: preview.followUps.length,
  });

  return (
    <form
      className="panel stack"
      aria-label="Review preview"
      aria-busy={posting}
      onSubmit={(e) => {
        e.preventDefault();
        void post({
          event,
          body: fullBody,
          comments,
          summaryDraftIds: preview.summaryDraftIds,
          followUpDraftIds: preview.followUps.map((f) => f.draftId),
          another,
        });
      }}
    >
      <h2>Review preview</h2>
      <RunningNotice running={reviewStillRunning} />
      <StaleNotice staleness={staleness} />
      {last && (
        <AlreadyPosted
          last={last}
          another={another}
          disabled={posting}
          onAnother={(a) => onChange({ another: a })}
        />
      )}
      <MarkdownField
        heading="Review summary"
        label="Review summary"
        value={body}
        disabled={posting}
        onChange={(b) => onChange({ body: b, summaryKept: false })}
      />
      {summaryKept && (
        <p className="muted">Your summary was kept. Claude's new summary was not used.</p>
      )}
      <OutsideDiff entries={preview.outsideDiff} />
      <InlineComments
        comments={labelled}
        disabled={posting}
        onChange={(i, b) =>
          onChange({ comments: comments.map((c, j) => (j === i ? { ...c, body: b } : c)) })
        }
      />
      {emptyComment && <p role="alert">{emptyComment.label} is empty: write it before posting.</p>}
      <FollowUps followUps={preview.followUps} twoReplies={twoReplies} />
      <ReviewType
        event={event}
        disabled={posting}
        ownPr={preview.ownPr}
        onChange={(ev) => onChange({ event: ev })}
      />
      <PostActions
        leftOutNotice={staleness ? null : leftOutLine(preview.leftOut)}
        nothingToPostNotice={emptyReview && !staleness ? NOTHING_TO_POST : null}
        posting={posting}
        error={error}
        canPost={
          !reviewStillRunning &&
          !twoReplies &&
          !emptyComment &&
          !emptyReview &&
          (!last || another) &&
          staleness === null
        }
        canRebuild={!reviewStillRunning}
        commentsEdited={comments.some((c, i) => c.body !== preview.comments[i]?.body)}
        onRebuild={onRebuild}
        onCancel={onCancel}
      />
    </form>
  );
}

const DRAFTS_CHANGED = 'The drafts changed since this preview was built.';

const STALE_NOTICES = {
  moved:
    'The session moved to new commits since this preview was built. Rebuild preview before posting.',
  changed: `${DRAFTS_CHANGED} Rebuild preview before posting.`,
};

const POST_REFUSED_DRAFTS_CHANGED = `${DRAFTS_CHANGED} Rebuild preview, then post again.`;

function StaleNotice({ staleness }: { staleness: Staleness }) {
  return staleness && <p role="status">{STALE_NOTICES[staleness]}</p>;
}

function usePosting(
  sessionId: number,
  onPosted: (review: PostedReview) => void,
  onFailed: (refused: boolean) => void,
) {
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function post({
    another,
    ...review
  }: {
    event: ReviewEvent;
    body: string;
    comments: PreviewComment[];
    summaryDraftIds: number[];
    followUpDraftIds: number[];
    another: boolean;
  }) {
    setPosting(true);
    setError(null);
    try {
      onPosted(
        await postJson<PostedReview>(`/api/sessions/${sessionId}/posted-reviews`, {
          ...review,
          ...(another && { another: true }),
        }),
      );
    } catch (e) {
      const refused = e instanceof ApiError && e.data.error === DRAFTS_CHANGED_SINCE_PREVIEW;
      setPosting(false);
      setError(refused ? POST_REFUSED_DRAFTS_CHANGED : errorMessage(e));
      onFailed(refused);
    }
  }
  return { posting, error, post };
}

function PostActions({
  leftOutNotice,
  nothingToPostNotice,
  posting,
  error,
  canPost,
  canRebuild,
  commentsEdited,
  onRebuild,
  onCancel,
}: {
  leftOutNotice: string | null;
  nothingToPostNotice: string | null;
  posting: boolean;
  error: string | null;
  canPost: boolean;
  canRebuild: boolean;
  commentsEdited: boolean;
  onRebuild: () => void;
  onCancel: () => void;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="stack post-actions">
      {leftOutNotice !== null && (
        <p role="status" className="muted">
          {leftOutNotice}
        </p>
      )}
      {nothingToPostNotice !== null && <p role="status">{nothingToPostNotice}</p>}
      {posting && <Fox sprite={FOX_CARRY} across />}
      {posting && (
        <ol className="steps">
          <li className="step-active">
            <Spinner /> Posting review to GitHub
          </li>
        </ol>
      )}
      {error !== null && <div role="alert">Posting failed: {error}</div>}
      <div className="row">
        <button type="submit" disabled={posting || !canPost}>
          Post review
        </button>
        <button type="button" className="btn-subtle" disabled={posting} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-subtle"
          disabled={posting || !canRebuild}
          onClick={() => (commentsEdited ? setAsking(true) : onRebuild())}
        >
          Rebuild preview
        </button>
      </div>
      {asking && (
        <div role="group" aria-label="Rebuild and replace your edits?" className="row">
          <span>
            Rebuilding updates the comments and replaces your edits to them. Your summary stays.
          </span>
          <button type="button" disabled={posting || !canRebuild} onClick={onRebuild}>
            Replace edits
          </button>
          <button type="button" className="btn-subtle" onClick={() => setAsking(false)}>
            Don’t rebuild
          </button>
        </div>
      )}
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function leftOutLine({ undecided, stale }: ReviewPreview['leftOut']): string | null {
  const undecidedPart = `${plural(undecided, 'suggestion is', 'suggestions are')} still undecided`;
  const stalePart = `${plural(stale, 'accepted draft is', 'accepted drafts are')} stale`;
  if (undecided > 0 && stale > 0) return `${undecidedPart} and ${stalePart}; they won't be posted.`;
  if (undecided > 0) return `${undecidedPart} and won't be posted.`;
  if (stale > 0) return `${stalePart} and won't be posted.`;
  return null;
}

function OutsideDiff({ entries }: { entries: string }) {
  if (entries === '') return null;
  return (
    <section aria-label="Comments outside the diff" className="stack">
      <h3>Comments outside the diff</h3>
      <p className="muted">Posted under your summary.</p>
      <Markdown>{entries}</Markdown>
    </section>
  );
}

interface LabelledComment {
  comment: PreviewComment;
  label: string;
}

const commentLabel = (c: PreviewComment) => `Comment on ${where(c.path, c)}`;

function withLabels(comments: PreviewComment[]): LabelledComment[] {
  const plain = comments.map((comment) => ({ comment, label: commentLabel(comment) }));
  return plain.map(({ comment, label }, i) => {
    const total = plain.filter((p) => p.label === label).length;
    const nth = plain.slice(0, i + 1).filter((p) => p.label === label).length;
    return { comment, label: total === 1 ? label : `${label} (${nth} of ${total})` };
  });
}

function InlineComments({
  comments,
  disabled,
  onChange,
}: {
  comments: LabelledComment[];
  disabled: boolean;
  onChange: (index: number, body: string) => void;
}) {
  if (comments.length === 0) return <p className="muted">No inline comments.</p>;
  const byFile = Map.groupBy(comments.entries(), ([, { comment }]) => comment.path);
  return [...byFile].map(([path, cs]) => (
    <section key={path} aria-label={path} className="stack">
      <h3 className="location">{path}</h3>
      {cs.map(([i, { comment: c, label }]) => (
        <article key={c.draftIds.join(',')} aria-label={label} className="stack">
          <MarkdownField
            heading={<span className="location muted">{where(c.path, c)}</span>}
            label={label}
            value={c.body}
            disabled={disabled}
            onChange={(b) => onChange(i, b)}
          />
        </article>
      ))}
    </section>
  ));
}

// The accepted follow-ups (#24), each under the thread it replies in, read-only: the thread's
// comments (the one it answers marked), then your reply. Two in one thread can't be posted together.
function FollowUps({
  followUps,
  twoReplies,
}: {
  followUps: PreviewFollowUp[];
  twoReplies: boolean;
}) {
  if (followUps.length === 0) return null;
  return (
    <section aria-label="Follow-ups" className="stack">
      <h3>Follow-ups</h3>
      {twoReplies && (
        <p role="alert">Two follow-ups reply to one thread: discard one before posting.</p>
      )}
      {followUps.map((f) => (
        <article key={f.draftId} aria-label={followUpLabel(f)} className="stack">
          {!f.thread.missing && (
            <div className="row">
              <span className="location muted">
                {f.thread.fileLevel
                  ? `${f.thread.path} (whole file)`
                  : `${f.thread.path}:${f.thread.line}`}
              </span>
              <a href={f.thread.url} target="_blank" rel="noopener noreferrer">
                View thread on GitHub
              </a>
            </div>
          )}
          <FollowUpThreadIfAny thread={f.thread} />
          <strong>Your reply</strong>
          <Markdown>{f.body}</Markdown>
        </article>
      ))}
    </section>
  );
}

const followUpLabel = ({ thread: t }: PreviewFollowUp) => {
  if (t.missing) return 'Follow-up';
  return t.fileLevel ? `Follow-up on ${t.path}` : `Follow-up on ${t.path}:${t.line}`;
};

// A review was posted for this session before: link it, and ask before posting another.
function AlreadyPosted({
  last,
  another,
  disabled,
  onAnother,
}: {
  last: PostedReview;
  another: boolean;
  disabled: boolean;
  onAnother: (another: boolean) => void;
}) {
  return (
    <div role="status" className="stack">
      <span>
        A review was already posted for this session.{' '}
        <a href={last.url} target="_blank" rel="noreferrer">
          View on GitHub
        </a>
      </span>
      <label>
        <input
          type="checkbox"
          checked={another}
          disabled={disabled}
          onChange={(e) => onAnother(e.target.checked)}
        />{' '}
        Post another review
      </label>
    </div>
  );
}

// Comment, Request changes or Approve. GitHub refuses an approve or request changes on your own
// PR (`ownPr`), so only Comment is offered there.
function ReviewType({
  event,
  disabled,
  ownPr,
  onChange,
}: {
  event: ReviewEvent;
  disabled: boolean;
  ownPr: boolean;
  onChange: (event: ReviewEvent) => void;
}) {
  const ownPrReason = useId();
  const refused = (ev: ReviewEvent) => ownPr && ev !== 'COMMENT';
  return (
    <fieldset className="stack" disabled={disabled}>
      <legend>Review type</legend>
      <div className="row">
        {EVENTS.map((ev) => (
          <label key={ev.value}>
            <input
              type="radio"
              name="event"
              value={ev.value}
              checked={event === ev.value}
              disabled={refused(ev.value)}
              aria-describedby={refused(ev.value) ? ownPrReason : undefined}
              onChange={() => onChange(ev.value)}
            />{' '}
            {ev.label}
          </label>
        ))}
      </div>
      {ownPr && (
        <span id={ownPrReason} className="muted">
          {OWN_PR_REFUSED}
        </span>
      )}
    </fieldset>
  );
}
