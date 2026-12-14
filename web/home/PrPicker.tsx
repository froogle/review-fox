import { type JSX, type SubmitEvent, useState } from 'react';

import type { PrSummary, Repo, Session } from '../api';
import { ErrorState } from '../ui/ErrorState';
import { Skeleton } from '../ui/Skeleton';
import { useJson } from '../ui/useJson';
import { PrFilterBar, usePrFilters } from './PrFilters';
import { CreationProgress, useSessionCreation } from './SessionCreation';

// The "Open a PR" side of the repo screen (RepoStart).
export function PrPicker({
  repo,
  onSession,
}: {
  repo: Repo;
  onSession: (s: Session) => void;
}): JSX.Element {
  const prFilters = usePrFilters(repo.path);
  const { url, filtered } = prFilters;
  const { data: prs, error: loadError, reload } = useJson<PrSummary[]>(url);
  const creation = useSessionCreation(onSession);
  const busy = creation.busy;

  return (
    <>
      <div className="mode-panel-head">
        <h2>Open a pull request</h2>
        <PastedPr busy={busy} onOpen={(pr) => void creation.start(repo.path, pr)} />
      </div>
      <CreationProgress creation={creation} />
      <PrFilterBar prFilters={prFilters} />
      <PrList
        prs={prs}
        loadError={loadError}
        filtered={filtered}
        busy={busy}
        onRetry={reload}
        onClear={prFilters.clearAll}
        onOpen={(n) => void creation.start(repo.path, n)}
      />
    </>
  );
}

// Opens a PR that isn't in the list, by its URL or number.
function PastedPr({ busy, onOpen }: { busy: boolean; onOpen: (pr: string) => void }) {
  const [pasted, setPasted] = useState('');
  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (pasted.trim()) onOpen(pasted.trim());
  }
  return (
    <form onSubmit={submit}>
      <label>
        PR URL or number <input value={pasted} onChange={(e) => setPasted(e.target.value)} />
      </label>
      <button type="submit" disabled={busy}>
        Open PR
      </button>
    </form>
  );
}

// The open PRs (each opens a session), or why there are none.
function PrList({
  prs,
  loadError,
  filtered,
  busy,
  onRetry,
  onClear,
  onOpen,
}: {
  prs: PrSummary[] | null;
  loadError: string | null;
  filtered: boolean;
  busy: boolean;
  onRetry: () => void;
  onClear: () => void;
  onOpen: (pr: number) => void;
}): JSX.Element {
  if (loadError !== null) {
    return <ErrorState title="Could not load open PRs" error={loadError} onRetry={onRetry} />;
  }
  if (prs === null) {
    return <Skeleton label="Loading PRs" rows={3} />;
  }
  if (filtered && prs.length === 0) {
    return (
      <div className="empty-state">
        <strong>No open PRs match these filters</strong>
        <button onClick={onClear}>Clear filters</button>
      </div>
    );
  }
  if (prs.length === 0) {
    return (
      <div className="empty-state">
        <strong>No open PRs</strong>
        Paste a PR URL or number above to open one anyway.
      </div>
    );
  }
  const match = prs.length === 1 ? ' matches' : ' match';
  return (
    <>
      <p className="muted pr-count">
        {prs.length} open PR{prs.length === 1 ? '' : 's'}
        {filtered ? match : ''}
      </p>
      <ul aria-label="Open PRs" className="rows card-grid prs">
        {prs.map((pr) => (
          <li key={pr.number}>
            <PrButton pr={pr} busy={busy} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </>
  );
}

function PrButton({
  pr,
  busy,
  onOpen,
}: {
  pr: PrSummary;
  busy: boolean;
  onOpen: (pr: number) => void;
}) {
  return (
    <button disabled={busy} onClick={() => onOpen(pr.number)}>
      <strong>
        #{pr.number} {pr.title}
      </strong>{' '}
      <small>
        {pr.isDraft && <span className="badge pr-draft">Draft</span>}
        {pr.author} · +{pr.additions} −{pr.deletions} · {pr.changedFiles} files
      </small>
    </button>
  );
}
