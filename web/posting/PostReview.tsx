import { type JSX, useEffect, useEffectEvent, useRef, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { FOX_CARRY, FOX_HOP } from '../../shared/foxSprites';
import { type Draft, getJson, type PostedReview, postJson, type ReviewPreview } from '../api';
import { useHeldEditCount } from '../sessionState/draftEdits';
import { type KeptPreview, type PreviewBasis, useKeptPreview } from '../sessionState/keptPreview';
import { useAgentsRunning } from '../sessionState/sessionEvents';
import { Fox } from '../ui/Fox';
import { Spinner } from '../ui/Spinner';
import { useElapsed } from '../ui/useElapsed';
import { useLatest } from '../ui/useLatest';
import { previewBasis, type Staleness, staleness, wouldBePosted } from './previewBasis';
import { ReviewPreviewForm, RunningNotice } from './ReviewPreviewForm';

function Elapsed() {
  const [start] = useState(() => Date.now());
  return <span className="muted">{useElapsed(start)}s</span>;
}

export function PostReview({
  sessionId,
  headSha,
  drafts,
  reloadDrafts,
}: {
  sessionId: number;
  headSha: string;
  drafts: Draft[];
  reloadDrafts: () => void;
}): JSX.Element {
  const { polishMine, update } = useKeptPreview(sessionId);
  const [open, setOpen] = useState(false);
  const agentsRunning = useAgentsRunning();
  const [last, setLast] = useState<PostedReview | null>(null);
  useEffect(() => {
    void (async () => {
      try {
        const posted = await getJson<PostedReview[]>(`/api/sessions/${sessionId}/posted-reviews`);
        setLast((current) => current ?? posted.at(-1) ?? null);
      } catch {
        // Only the footer's "posted" line is missing then; the modal reports its own load errors.
      }
    })();
  }, [sessionId]);

  return (
    <div className="stack">
      <PostStart
        postedIds={drafts.filter(wouldBePosted).map((d) => d.id)}
        agentsRunning={agentsRunning}
        polishMine={polishMine}
        onPolishMine={(polish) => update(() => ({ polishMine: polish }))}
        onStart={() => setOpen(true)}
      />
      {last && (
        <p role="status">
          Posted ✓{' '}
          <a href={last.url} target="_blank" rel="noreferrer">
            View on GitHub
          </a>
        </p>
      )}
      {open && (
        <PostReviewDialog
          sessionId={sessionId}
          basisOf={(plain) => previewBasis(drafts, headSha, plain, polishMine)}
          agentsRunning={agentsRunning}
          onPosted={(review) => {
            setLast(review);
            update(() => ({ kept: null }));
            reloadDrafts();
          }}
          onRefused={reloadDrafts}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function PostReviewDialog({
  sessionId,
  basisOf,
  agentsRunning,
  onPosted,
  onRefused,
  onClose,
}: {
  sessionId: number;
  basisOf: (plain: boolean) => PreviewBasis;
  agentsRunning: boolean;
  onPosted: (review: PostedReview) => void;
  onRefused: () => void;
  onClose: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const { phase, setPhase, consolidate, openPlain, refreshLeftOut } = usePostingPhase(
    sessionId,
    basisOf,
  );
  const { kept } = useKeptPreview(sessionId);
  const keptStaleness = kept && staleness(kept, basisOf(kept.plain));
  const onOpened = useEffectEvent(() => {
    ref.current?.showModal();
    if (kept) {
      setPhase({ kind: 'editing' });
      void refreshLeftOut();
    } else void consolidate();
  });
  useEffect(() => onOpened(), []);
  const posting = () => !!ref.current?.querySelector('form[aria-busy="true"]');
  const onRunsFinished = useEffectEvent(() => {
    if (phase.kind === 'editing' && !posting()) void refreshLeftOut();
  });
  useEffect(() => {
    if (!agentsRunning) onRunsFinished();
  }, [agentsRunning]);
  const close = () => ref.current?.close();
  const closedWhilePosting = useRef(false);

  return (
    <dialog
      ref={ref}
      className="panel modal post-dialog stack"
      aria-label="Post review"
      onClose={() => {
        if (posting()) closedWhilePosting.current = true;
        else onClose();
      }}
      onCancel={(e) => {
        if (posting()) e.preventDefault();
      }}
    >
      <PhaseView
        phase={phase}
        sessionId={sessionId}
        keptStaleness={keptStaleness}
        agentsRunning={agentsRunning}
        consolidate={consolidate}
        openPlain={openPlain}
        onPosted={(review) => {
          setPhase({ kind: 'posted', review });
          onPosted(review);
          if (closedWhilePosting.current) onClose();
        }}
        onPostFailed={(refused) => {
          if (refused) onRefused();
          if (!closedWhilePosting.current) return;
          closedWhilePosting.current = false;
          ref.current?.showModal();
        }}
        onClose={close}
      />
    </dialog>
  );
}

function PhaseView({
  phase,
  sessionId,
  keptStaleness,
  agentsRunning,
  consolidate,
  openPlain,
  onPosted,
  onPostFailed,
  onClose,
}: {
  phase: Phase;
  sessionId: number;
  keptStaleness: Staleness;
  agentsRunning: boolean;
  consolidate: () => Promise<void>;
  openPlain: () => Promise<void>;
  onPosted: (review: PostedReview) => void;
  onPostFailed: (refused: boolean) => void;
  onClose: () => void;
}): JSX.Element | null {
  const { kept, changeKept } = useKeptPreview(sessionId);
  if (phase.kind === 'opening') return null;
  if (phase.kind === 'consolidating') return <Consolidating onSkip={() => void openPlain()} />;
  if (phase.kind === 'consolidateFailed') {
    return (
      <div role="alert">
        <p>Claude couldn't tidy the review. You can post your comments as written.</p>
        <button onClick={() => void openPlain()}>Continue without Claude</button>{' '}
        <button onClick={() => void consolidate()}>Try again</button>{' '}
        <button onClick={onClose}>Cancel</button>
        <details>
          <summary>Details</summary>
          {phase.error}
        </details>
      </div>
    );
  }
  if (phase.kind === 'loading') {
    return (
      <p>
        <Spinner /> Building review preview
      </p>
    );
  }
  if (phase.kind === 'loadFailed') {
    return (
      <div role="alert">
        Couldn't build the review preview: {phase.error}{' '}
        <button onClick={() => void openPlain()}>Retry</button>{' '}
        <button onClick={onClose}>Cancel</button>
      </div>
    );
  }
  if (phase.kind === 'posted') {
    return (
      <div className="stack">
        <Fox sprite={FOX_HOP} />
        <p role="status">
          Review posted.{' '}
          <a href={phase.review.url} target="_blank" rel="noreferrer">
            View on GitHub
          </a>
        </p>
        <div className="row">
          <button onClick={onClose}>Close</button>
        </div>
      </div>
    );
  }
  if (!kept) return null;
  return (
    <ReviewPreviewForm
      sessionId={sessionId}
      kept={kept}
      staleness={keptStaleness}
      onRebuild={() => void (kept.plain ? openPlain() : consolidate())}
      onChange={(change) => changeKept(() => change)}
      agentsRunning={agentsRunning}
      onPosted={onPosted}
      onPostFailed={onPostFailed}
      onCancel={onClose}
    />
  );
}

type Phase =
  | { kind: 'opening' }
  | { kind: 'consolidating' }
  | { kind: 'consolidateFailed'; error: string }
  | { kind: 'loading' }
  | { kind: 'loadFailed'; error: string }
  | { kind: 'editing' }
  | { kind: 'posted'; review: PostedReview };

const keepOldLine = () => null;

function usePostingPhase(sessionId: number, basisOf: (plain: boolean) => PreviewBasis) {
  const [phase, setPhase] = useState<Phase>({ kind: 'opening' });
  const abort = useRef<AbortController | null>(null);
  const { polishMine, update, changeKept } = useKeptPreview(sessionId);

  const startRead = useLatest();

  useEffect(() => () => abort.current?.abort(), []);

  const show = (
    [preview, previous]: [ReviewPreview, PostedReview[]],
    built: Pick<KeptPreview, 'plain' | 'basis'>,
  ) => {
    update(({ kept: old }) => {
      const summaryEdited = old !== null && old.body !== old.preview.body;
      return {
        kept: {
          preview,
          previous,
          body: summaryEdited ? old.body : preview.body,
          comments: preview.comments,
          event: preview.ownPr ? 'COMMENT' : (old?.event ?? 'COMMENT'),
          another: old?.another ?? false,
          summaryKept: summaryEdited && preview.body.trim() !== '' && preview.body !== old.body,
          ...built,
        },
      };
    });
    setPhase({ kind: 'editing' });
  };

  async function build(plain: boolean) {
    startRead();
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setPhase({ kind: plain ? 'loading' : 'consolidating' });
    const basis = basisOf(plain);
    const init = { signal: ctrl.signal };
    try {
      const built = await Promise.all([
        plain
          ? getJson<ReviewPreview>(`/api/sessions/${sessionId}/post-preview`, init)
          : postJson<ReviewPreview>(
              `/api/sessions/${sessionId}/consolidated-preview`,
              { polishMine },
              init,
            ),
        getJson<PostedReview[]>(`/api/sessions/${sessionId}/posted-reviews`, init),
      ]);
      if (!ctrl.signal.aborted) show(built, { plain, basis });
    } catch (e) {
      if (ctrl.signal.aborted) return;
      const error = errorMessage(e);
      setPhase(plain ? { kind: 'loadFailed', error } : { kind: 'consolidateFailed', error });
    }
  }

  const refreshLeftOut = async () => {
    const latest = startRead();
    const fresh = await getJson<ReviewPreview>(`/api/sessions/${sessionId}/post-preview`).catch(
      keepOldLine,
    );
    if (!fresh || !latest()) return;
    const { leftOut } = fresh;
    changeKept(({ preview }) => ({ preview: { ...preview, leftOut } }));
  };
  return {
    phase,
    setPhase,
    consolidate: () => build(false),
    openPlain: () => build(true),
    refreshLeftOut,
  };
}

// Before posting: start (consolidating the drafts with Claude), optionally polishing your own
// drafts too. Not while reviewers are running.
const unsavedEditsQuestion = (count: number) =>
  count === 1
    ? "1 draft going in the review has an edit you haven't saved. The review uses its saved text."
    : `${count} drafts going in the review have edits you haven't saved. The review uses their saved text.`;

function PostStart({
  postedIds,
  agentsRunning,
  polishMine,
  onPolishMine,
  onStart,
}: {
  postedIds: readonly number[];
  agentsRunning: boolean;
  polishMine: boolean;
  onPolishMine: (polish: boolean) => void;
  onStart: () => void;
}) {
  const held = useHeldEditCount(postedIds);
  const [asking, setAsking] = useState(false);
  if (asking && held === 0) setAsking(false);
  const start = () => {
    setAsking(false);
    onStart();
  };
  return (
    <div className="stack">
      <RunningNotice running={agentsRunning} />
      <div className="row">
        <button onClick={() => (held > 0 ? setAsking(true) : start())} disabled={agentsRunning}>
          Post review…
        </button>
        <label>
          <input
            type="checkbox"
            checked={polishMine}
            onChange={(e) => onPolishMine(e.target.checked)}
          />{' '}
          Polish mine too
        </label>
      </div>
      {asking && (
        <div role="group" aria-label={unsavedEditsQuestion(held)} className="row draft-discard">
          <span>{unsavedEditsQuestion(held)}</span>
          <button type="button" onClick={start} disabled={agentsRunning}>
            Post review anyway
          </button>
          <button type="button" className="btn-subtle" onClick={() => setAsking(false)}>
            Keep editing
          </button>
        </div>
      )}
    </div>
  );
}

function Consolidating({ onSkip }: { onSkip: () => void }) {
  return (
    <div className="stack">
      <Fox sprite={FOX_CARRY} across />
      <ol className="steps">
        <li className="step-active">
          <Spinner /> Consolidating drafts with Claude (Sonnet) <Elapsed />
        </li>
      </ol>
      <div className="row">
        <button className="btn-subtle" onClick={onSkip}>
          Skip: use unconsolidated preview
        </button>
      </div>
    </div>
  );
}
