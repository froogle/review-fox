import { type JSX, type SubmitEvent, useId, useState } from 'react';

import type { LocalBases, Repo, Session } from '../api';
import { sessionTitle } from '../sessionState/sessionWords';
import { Brand } from '../ui/Brand';
import { ErrorState } from '../ui/ErrorState';
import { Skeleton } from '../ui/Skeleton';
import { useJson } from '../ui/useJson';
import { PrPicker } from './PrPicker';
import { CreationProgress, useSessionCreation } from './SessionCreation';

export function RepoStart({
  repo,
  sessions,
  search,
  onSearch,
  onSession,
  onHome,
}: {
  repo: Repo;
  sessions: Session[];
  search: string | null;
  onSearch: (q: string | null) => void;
  onSession: (s: Session) => void;
  onHome: () => void;
}): JSX.Element {
  const [local, setLocal] = useState(false);
  const id = useId();
  const reviews = sessions.filter((s) => s.kind === 'local' && s.repo === repo.path);
  return (
    <main>
      <div className="home-brand repo-nav">
        <Brand />
        <button className="btn-subtle" onClick={onHome}>
          ← All repos
        </button>
      </div>
      <div className="repo-head">
        <div>
          <h1>{repo.name}</h1>
          <p className="mono muted">{repo.path}</p>
        </div>
        <button aria-expanded={local} aria-controls={id} onClick={() => setLocal(!local)}>
          Review my changes
        </button>
      </div>
      {reviews.length > 0 && (
        <section className="repo-panel">
          <h2>Open reviews of your changes</h2>
          <ul aria-label="Open reviews of your changes">
            {reviews.map((s) => (
              <li key={s.id}>
                <button onClick={() => onSession(s)}>{sessionTitle(s)}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {local && (
        <section id={id} className="repo-panel">
          <h2>Review your local changes</h2>
          <LocalPicker repo={repo} reviews={reviews} onSession={onSession} />
        </section>
      )}
      <PrPicker
        repo={repo}
        sessions={sessions}
        query={search}
        onQuery={onSearch}
        onSession={onSession}
      />
    </main>
  );
}

// Local mode: everything in the working tree (unpushed commits, staged, unstaged and untracked
// files) against the merge-base with a base the user picks. The checkout itself is never changed.
function LocalPicker({
  repo,
  reviews,
  onSession,
}: {
  repo: Repo;
  reviews: Session[];
  onSession: (s: Session) => void;
}) {
  const {
    data: bases,
    error: loadError,
    reload,
  } = useJson<LocalBases>(`/api/local-bases?repo=${encodeURIComponent(repo.path)}`);
  const [typed, setTyped] = useState<string | null>(null); // null until the user edits the base
  const base = typed ?? bases?.defaultBase ?? '';
  const creation = useSessionCreation(onSession);
  const reopens = reviews.some((s) => s.baseRef === base.trim());

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (base.trim()) void creation.startLocal(repo.path, base.trim());
  }

  if (loadError !== null) {
    return (
      <ErrorState title="Could not read the repo's branches" error={loadError} onRetry={reload} />
    );
  }
  if (!bases) {
    return <Skeleton label="Loading branches" rows={1} />;
  }
  return (
    <>
      <p className="muted">
        Reviews{' '}
        {bases.branch === null ? 'the detached HEAD' : <span className="mono">{bases.branch}</span>}{' '}
        as it is on disk: unpushed commits plus staged, unstaged and untracked files (ignored files
        are left out). Your checkout is not changed.
      </p>
      <form onSubmit={submit}>
        <label>
          Base branch or commit{' '}
          <input
            role="combobox"
            list="local-bases"
            className="mono"
            value={base}
            placeholder="origin/main or a commit SHA"
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <datalist id="local-bases">
          {bases.branches.map((b) => (
            <option key={b} value={b} />
          ))}
        </datalist>
        <button type="submit" disabled={creation.busy || !base.trim()}>
          {reopens ? (
            <>
              Open your review against <span className="mono">{base.trim()}</span>
            </>
          ) : (
            'Start reviewing my changes'
          )}
        </button>
      </form>
      {reopens && (
        <p className="muted">
          You already have a review of your changes against {base.trim()} open. It shows them as
          they were when it started; press Refresh snapshot there to add later edits.
        </p>
      )}
      <p className="faint">
        Diffs against the merge-base of your work and this base
        {bases.defaultBase === null ? (
          ': no default branch found, so pick one'
        ) : (
          <>
            {' '}
            (default: <span className="mono">{bases.defaultBase}</span>,{' '}
            {bases.defaultBase.startsWith('origin/')
              ? "origin's default branch"
              : "this repo's main branch"}
            )
          </>
        )}
        .
      </p>
      <CreationProgress creation={creation} />
    </>
  );
}
