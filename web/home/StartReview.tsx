import { type JSX, useEffect, useRef } from 'react';

import type { PrSummary } from '../api';

export const prFacts = (pr: PrSummary): string =>
  `${pr.author} · +${pr.additions} −${pr.deletions} · ${pr.changedFiles} files`;

export function StartReviewDialog({
  pr,
  onStart,
  onCancel,
}: {
  pr: PrSummary;
  onStart: () => void;
  onCancel: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    cancel.current?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      className="panel modal start-review stack"
      aria-label="Start review"
      onClose={onCancel}
    >
      <h3>Start review</h3>
      <p>
        <strong>
          #{pr.number} {pr.title}
        </strong>
        <br />
        <span className="muted">{prFacts(pr)}</span>
      </p>
      <p className="muted">
        Creates a workspace for this PR and starts the reviewers. They are Claude agents: they take
        a few minutes and use tokens.
      </p>
      <span className="row">
        <button className="btn-primary" onClick={onStart}>
          Start review
        </button>
        <button ref={cancel} className="btn-subtle" onClick={() => ref.current?.close()}>
          Cancel
        </button>
      </span>
    </dialog>
  );
}
