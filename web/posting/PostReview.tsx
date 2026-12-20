import { type JSX, useEffect, useEffectEvent, useRef, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { type Draft, getJson, type PostedReview, postJson, type ReviewPreview } from '../api';
import { type KeptPreview, type PreviewBasis, useKeptPreview } from '../sessionState/keptPreview';
import { useAgentsRunning } from '../sessionState/sessionEvents';
import { Spinner } from '../ui/Spinner';
import { useElapsed } from '../ui/useElapsed';
import { previewBasis, staleness } from './previewBasis';
import { ReviewPreviewForm, RunningNotice } from './ReviewPreviewForm';

function Elapsed() {
  const [start] = useState(() => Date.now());
  return <span className="muted">{useElapsed(start)}s</span>;
}

// Spec §10: Claude consolidation (falling back to the plain drafts if it fails or is
// skipped), then the preview, posted only on explicit confirm. The drafts panel footer holds the
// Post review… button and what was posted last; the posting itself happens in a modal (#15).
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

// The posting flow in a native modal <dialog> (backdrop, focus trap, Escape to close), opened on
// mount: consolidation (or the plain drafts), the preview, then the posted review's link.
// Closing it (Cancel, Close or Escape) unmounts it, which stops a running consolidation. While a
// review is posting it stays open (Escape too, like the disabled Cancel), so the outcome shows. A
// browser may close it anyway (a second Escape can't be refused): then it stays mounted until the
// post settles, and opens again to show a failure with the edits, or goes once the review is out.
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
  const { phase, setPhase, consolidate, openPlain } = usePostingPhase(sessionId, basisOf);
  const { kept } = useKeptPreview(sessionId);
  // Once, on opening: consolidate starts a new run each time it is called.
  const onOpened = useEffectEvent(() => {
    ref.current?.showModal();
    if (kept) setPhase({ kind: 'editing' });
    else void consolidate();
  });
  useEffect(() => onOpened(), []);
  const close = () => ref.current?.close();
  const closedWhilePosting = useRef(false);
  const posting = () => !!ref.current?.querySelector('form[aria-busy="true"]');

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
        basisOf={basisOf}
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

// What the modal shows in each phase of posting.
function PhaseView({
  phase,
  sessionId,
  basisOf,
  agentsRunning,
  consolidate,
  openPlain,
  onPosted,
  onPostFailed,
  onClose,
}: {
  phase: Phase;
  sessionId: number;
  basisOf: (plain: boolean) => PreviewBasis;
  agentsRunning: boolean;
  consolidate: () => Promise<void>;
  openPlain: () => Promise<void>;
  onPosted: (review: PostedReview) => void;
  onPostFailed: (refused: boolean) => void;
  onClose: () => void;
}): JSX.Element | null {
  const { kept, update } = useKeptPreview(sessionId);
  if (phase.kind === 'opening') return null;
  if (phase.kind === 'consolidating') return <Consolidating onSkip={() => void openPlain()} />;
  if (phase.kind === 'consolidateFailed') {
    return (
      <div role="alert">
        {phase.error} <button onClick={() => void consolidate()}>Retry</button>{' '}
        <button onClick={() => void openPlain()}>Use unconsolidated preview</button>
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
        <button onClick={() => void openPlain()}>Retry</button>
      </div>
    );
  }
  if (phase.kind === 'posted') {
    return (
      <div className="stack">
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
      staleness={staleness(kept, basisOf(kept.plain))}
      onRebuild={() => void (kept.plain ? openPlain() : consolidate())}
      onChange={(change) => update(({ kept: k }) => ({ kept: k && { ...k, ...change } }))}
      agentsRunning={agentsRunning}
      onPosted={onPosted}
      onPostFailed={onPostFailed}
      onCancel={onClose}
    />
  );
}

// `opening`: the dialog is still empty when showModal() runs, so the browser focuses the dialog and
// not Skip, which a second Enter on Post review… would press.
type Phase =
  | { kind: 'opening' }
  | { kind: 'consolidating' }
  | { kind: 'consolidateFailed'; error: string }
  | { kind: 'loading' }
  | { kind: 'loadFailed'; error: string }
  | { kind: 'editing' }
  | { kind: 'posted'; review: PostedReview };

// Where posting is: from consolidating the drafts (or loading them as they are) to the preview
// and the posted review. Closing the modal (or leaving the drafts panel) stops a consolidation.
function usePostingPhase(sessionId: number, basisOf: (plain: boolean) => PreviewBasis) {
  const [phase, setPhase] = useState<Phase>({ kind: 'opening' });
  const abort = useRef<AbortController | null>(null);
  const { polishMine, update } = useKeptPreview(sessionId);

  useEffect(() => () => abort.current?.abort(), []);

  const show = (
    [preview, previous]: [ReviewPreview, PostedReview[]],
    built: Pick<KeptPreview, 'plain' | 'basis'>,
  ) => {
    update(({ kept: old }) => ({
      kept: {
        preview,
        previous,
        body: preview.body,
        event: preview.ownPr ? 'COMMENT' : (old?.event ?? 'COMMENT'),
        another: old?.another ?? false,
        ...built,
      },
    }));
    setPhase({ kind: 'editing' });
  };

  async function build(plain: boolean) {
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

  const consolidate = () => build(false);
  const openPlain = () => build(true);
  return { phase, setPhase, consolidate, openPlain };
}

// Before posting: start (consolidating the drafts with Claude), optionally polishing your own
// drafts too. Not while reviewers are running.
function PostStart({
  agentsRunning,
  polishMine,
  onPolishMine,
  onStart,
}: {
  agentsRunning: boolean;
  polishMine: boolean;
  onPolishMine: (polish: boolean) => void;
  onStart: () => void;
}) {
  return (
    <div className="stack">
      <RunningNotice running={agentsRunning} />
      <div className="row">
        <button onClick={onStart} disabled={agentsRunning}>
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
    </div>
  );
}

function Consolidating({ onSkip }: { onSkip: () => void }) {
  return (
    <div className="stack">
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
