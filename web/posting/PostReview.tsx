import { type JSX, useEffect, useEffectEvent, useRef, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { type Draft, getJson, type PostedReview, postJson, type ReviewPreview } from '../api';
import { type KeptPreview, useKeptPreview } from '../sessionState/keptPreview';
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
// `onPosted`: the review went out, so its drafts are posted now (#20) and the queue should load
// them again.
export function PostReview({
  sessionId,
  headSha,
  drafts,
  onPosted,
}: {
  sessionId: number;
  headSha: string;
  drafts: Draft[];
  onPosted: () => void;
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
          headSha={headSha}
          drafts={drafts}
          agentsRunning={agentsRunning}
          onPosted={(review) => {
            setLast(review);
            onPosted();
          }}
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
  headSha,
  drafts,
  agentsRunning,
  onPosted,
  onClose,
}: {
  sessionId: number;
  headSha: string;
  drafts: Draft[];
  agentsRunning: boolean;
  onPosted: (review: PostedReview) => void;
  onClose: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const { phase, setPhase, consolidate, openPlain } = usePostingPhase(sessionId, headSha, drafts);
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
        headSha={headSha}
        drafts={drafts}
        agentsRunning={agentsRunning}
        consolidate={consolidate}
        openPlain={openPlain}
        onPosted={(review) => {
          setPhase({ kind: 'posted', review });
          onPosted(review);
          if (closedWhilePosting.current) onClose();
        }}
        onPostFailed={() => {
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
  headSha,
  drafts,
  agentsRunning,
  consolidate,
  openPlain,
  onPosted,
  onPostFailed,
  onClose,
}: {
  phase: Phase;
  sessionId: number;
  headSha: string;
  drafts: Draft[];
  agentsRunning: boolean;
  consolidate: () => Promise<void>;
  openPlain: () => Promise<void>;
  onPosted: (review: PostedReview) => void;
  onPostFailed: () => void;
  onClose: () => void;
}): JSX.Element | null {
  const { kept, polishMine, update } = useKeptPreview(sessionId);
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
      staleness={staleness(kept, previewBasis(drafts, headSha, kept.plain, polishMine))}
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
function usePostingPhase(sessionId: number, headSha: string, drafts: Draft[]) {
  const [phase, setPhase] = useState<Phase>({ kind: 'opening' });
  const abort = useRef<AbortController | null>(null);
  const { polishMine, update } = useKeptPreview(sessionId);

  useEffect(() => () => abort.current?.abort(), []);

  const show = (
    [preview, previous]: [ReviewPreview, PostedReview[]],
    built: Pick<KeptPreview, 'plain' | 'basis'>,
  ) => {
    update(() => ({
      kept: { preview, previous, body: preview.body, event: 'COMMENT', another: false, ...built },
    }));
    setPhase({ kind: 'editing' });
  };

  const loadPosted = () => getJson<PostedReview[]>(`/api/sessions/${sessionId}/posted-reviews`);

  async function consolidate() {
    const ctrl = new AbortController();
    abort.current = ctrl;
    setPhase({ kind: 'consolidating' });
    const basis = previewBasis(drafts, headSha, false, polishMine);
    try {
      const built = await Promise.all([
        postJson<ReviewPreview>(
          `/api/sessions/${sessionId}/consolidated-preview`,
          { polishMine },
          { signal: ctrl.signal },
        ),
        loadPosted(),
      ]);
      show(built, { plain: false, basis });
    } catch (e) {
      if (!ctrl.signal.aborted) setPhase({ kind: 'consolidateFailed', error: errorMessage(e) });
    }
  }

  async function openPlain() {
    abort.current?.abort();
    setPhase({ kind: 'loading' });
    const basis = previewBasis(drafts, headSha, true, polishMine);
    try {
      const built = await Promise.all([
        getJson<ReviewPreview>(`/api/sessions/${sessionId}/post-preview`),
        loadPosted(),
      ]);
      show(built, { plain: true, basis });
    } catch (e) {
      setPhase({ kind: 'loadFailed', error: errorMessage(e) });
    }
  }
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
