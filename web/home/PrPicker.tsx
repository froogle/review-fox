import { type JSX, type SubmitEvent, useState } from 'react';

import type { PrPage, PrSummary, Repo, RepoPrs, Session } from '../api';
import { ErrorState } from '../ui/ErrorState';
import { Skeleton } from '../ui/Skeleton';
import { useJson } from '../ui/useJson';
import { CreationProgress, useSessionCreation } from './SessionCreation';

const PR_URL = /^https?:\/\//i;
const PR_NUMBER = /^#?(\d+)$/;

// What a PR button needs: whether a session is starting, which PRs have an open session, and how
// to open one.
interface Opener {
  busy: boolean;
  withSession: Set<number>;
  onOpen: (pr: number) => void;
}

// The PR side of the repo page (#76): one search box, then either the search results or the
// three lists (feedback waiting, review requested, my open PRs).
export function PrPicker({
  repo,
  sessions,
  onSession,
}: {
  repo: Repo;
  sessions: Session[];
  onSession: (s: Session) => void;
}): JSX.Element {
  const creation = useSessionCreation(onSession);
  const [text, setText] = useState('');
  const [query, setQuery] = useState<string | null>(null); // the search shown, if any
  const [hint, setHint] = useState(false);
  const opener: Opener = {
    busy: creation.busy,
    withSession: new Set(
      sessions.filter((s) => s.kind === 'pr' && s.repo === repo.path).map((s) => s.prNumber),
    ),
    onOpen: (pr) => void creation.start(repo.path, pr),
  };

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const typed = text.trim();
    setHint(typed === '');
    if (typed === '') return;
    if (PR_URL.test(typed)) void creation.start(repo.path, typed);
    else setQuery(typed);
  }

  function clear() {
    setText('');
    setQuery(null);
    setHint(false);
  }

  return (
    <>
      <form role="search" className="pr-search" onSubmit={submit}>
        <input
          type="search"
          aria-label="Search open PRs"
          placeholder="Author, title, #number or a PR URL"
          maxLength={200}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={creation.busy}>
          Search
        </button>
        {query !== null && (
          <button type="button" className="btn-subtle" onClick={clear}>
            Clear search
          </button>
        )}
      </form>
      {hint && <p className="muted">Type an author, title or PR number, or paste a PR URL.</p>}
      <CreationProgress creation={creation} />
      {query === null ? (
        <RepoLists repo={repo} opener={opener} />
      ) : (
        <SearchResults repo={repo} query={query} opener={opener} />
      )}
    </>
  );
}

function RepoLists({ repo, opener }: { repo: Repo; opener: Opener }): JSX.Element {
  const { data, error, reload } = useJson<RepoPrs>(
    `/api/repo-prs?repo=${encodeURIComponent(repo.path)}`,
  );
  if (error !== null) {
    return <ErrorState title="Could not load the PRs" error={error} onRetry={reload} />;
  }
  if (data === null) return <Skeleton label="Loading PRs" rows={3} />;
  return (
    <>
      <PrSection
        title="Feedback waiting"
        page={{ prs: data.feedbackWaiting, total: data.feedbackWaiting.length }}
        empty="No PRs with feedback waiting."
        opener={opener}
      />
      <PrSection
        title="Review requested"
        page={data.requested}
        empty="No review requests."
        opener={opener}
      />
      <PrSection
        title="My open PRs"
        page={data.mine}
        empty="You have no open PRs."
        opener={opener}
      />
    </>
  );
}

function SearchResults({
  repo,
  query,
  opener,
}: {
  repo: Repo;
  query: string;
  opener: Opener;
}): JSX.Element {
  const { data, error, reload } = useJson<PrPage>(
    `/api/prs?repo=${encodeURIComponent(repo.path)}&q=${encodeURIComponent(query)}`,
  );
  if (error !== null) {
    return <ErrorState title="Could not search the PRs" error={error} onRetry={reload} />;
  }
  if (data === null) return <Skeleton label="Searching" rows={2} />;
  const number = PR_NUMBER.exec(query)?.[1];
  const empty =
    number === undefined ? `No open PR matches “${query}”.` : `No open PR #${number} in this repo.`;
  return <PrSection title="Search results" page={data} empty={empty} opener={opener} />;
}

// A titled list of PRs, saying when it is capped, or a plain line when it is empty.
function PrSection({
  title,
  page,
  empty,
  opener,
}: {
  title: string;
  page: PrPage;
  empty: string;
  opener: Opener;
}): JSX.Element {
  const { prs, total } = page;
  return (
    <section className="repo-panel pr-section">
      <h2>{title}</h2>
      {total > prs.length && (
        <p className="muted pr-count">
          Showing {prs.length} of {total}
        </p>
      )}
      {prs.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul aria-label={title} className="rows card-grid prs">
          {prs.map((pr) => (
            <li key={pr.number}>
              <PrButton pr={pr} opener={opener} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PrButton({ pr, opener }: { pr: PrSummary; opener: Opener }) {
  return (
    <button disabled={opener.busy} onClick={() => opener.onOpen(pr.number)}>
      <strong>
        #{pr.number} {pr.title}
      </strong>{' '}
      <small>
        {opener.withSession.has(pr.number) && (
          <span className="badge status-pass pr-session">Open session</span>
        )}
        {pr.isDraft && <span className="badge pr-draft">Draft</span>}
        {pr.author} · +{pr.additions} −{pr.deletions} · {pr.changedFiles} files
      </small>
    </button>
  );
}
