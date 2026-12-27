import { type JSX, type SubmitEvent, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { FOX_TILT } from '../../shared/foxSprites';
import {
  getJson,
  type NoGitHub,
  type PrPage,
  type PrSummary,
  type Repo,
  type RepoPrs,
  type Session,
} from '../api';
import { ErrorState } from '../ui/ErrorState';
import { Fox } from '../ui/Fox';
import { Skeleton } from '../ui/Skeleton';
import { Spinner } from '../ui/Spinner';
import { useJson } from '../ui/useJson';
import { CreationProgress, useSessionCreation } from './SessionCreation';
import { prFacts, StartReviewDialog } from './StartReview';

const PR_URL = /^https?:\/\//i;
const PR_NUMBER = /^#?(\d+)$/;

const searchUrl = (repo: Repo, q: string) =>
  `/api/prs?repo=${encodeURIComponent(repo.path)}&q=${encodeURIComponent(q)}`;

interface Opener {
  busy: boolean;
  withSession: Set<number>;
  onOpen: (pr: PrSummary) => void;
}

export function PrPicker({
  repo,
  sessions,
  query,
  onQuery,
  onSession,
}: {
  repo: Repo;
  sessions: Session[];
  query: string | null;
  onQuery: (q: string | null) => void;
  onSession: (s: Session) => void;
}): JSX.Element {
  const creation = useSessionCreation(onSession);
  const [text, setText] = useState(query ?? '');
  const [shownQuery, setShownQuery] = useState(query);
  if (shownQuery !== query) {
    setShownQuery(query);
    setText(query ?? '');
  }
  const [hint, setHint] = useState(false);
  const [asked, setAsked] = useState<PrSummary | null>(null);
  const withSession = new Set(
    sessions.filter((s) => s.kind === 'pr' && s.repo === repo.path).map((s) => s.prNumber),
  );
  const opener: Opener = {
    busy: creation.busy,
    withSession,
    onOpen: (pr) => {
      if (withSession.has(pr.number)) void creation.start(repo.path, pr.number);
      else setAsked(pr);
    },
  };
  const pasted = usePastedPr(repo, opener.onOpen);

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const typed = text.trim();
    setHint(typed === '');
    pasted.forget();
    if (typed === '') {
      onQuery(null);
      return;
    }
    if (!PR_URL.test(typed)) {
      onQuery(typed);
      return;
    }
    if (query !== null) {
      setShownQuery(null);
      onQuery(null);
    }
    void pasted.lookUp(typed);
  }

  function clear() {
    setText('');
    onQuery(null);
    setHint(false);
    pasted.forget();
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
        <button type="submit" disabled={creation.busy || pasted.pending}>
          {pasted.pending && <Spinner />} Search
        </button>
        {query !== null && (
          <button type="button" className="btn-subtle" onClick={clear}>
            Clear search
          </button>
        )}
      </form>
      {hint && <p className="muted">Type an author, title or PR number, or paste a PR URL.</p>}
      {pasted.error !== null && <p role="alert">Could not open that PR: {pasted.error}</p>}
      {pasted.noRemote && (
        <p className="muted">That PR can't be opened here: this repo has no GitHub remote.</p>
      )}
      <CreationProgress creation={creation} />
      {asked && (
        <StartReviewDialog
          pr={asked}
          onStart={() => {
            setAsked(null);
            void creation.start(repo.path, asked.number);
          }}
          onCancel={() => setAsked(null)}
        />
      )}
      {query === null ? (
        <RepoLists repo={repo} opener={opener} />
      ) : (
        <SearchResults repo={repo} query={query} opener={opener} />
      )}
    </>
  );
}

const isNoGitHub = (x: object): x is NoGitHub => 'noGitHubRemote' in x;

function usePastedPr(repo: Repo, onFound: (pr: PrSummary) => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noRemote, setNoRemote] = useState(false);
  async function lookUp(url: string) {
    setPending(true);
    try {
      const page = await getJson<PrPage | NoGitHub>(searchUrl(repo, url));
      if (isNoGitHub(page)) {
        setNoRemote(true);
        return;
      }
      const [pr] = page.prs;
      if (pr) onFound(pr);
      else setError('No open PR at that URL.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }
  function forget() {
    setError(null);
    setNoRemote(false);
  }
  return { pending, error, noRemote, lookUp, forget };
}

function RepoLists({ repo, opener }: { repo: Repo; opener: Opener }): JSX.Element {
  const { data, error, reload } = useJson<RepoPrs | NoGitHub>(
    `/api/repo-prs?repo=${encodeURIComponent(repo.path)}`,
  );
  if (error !== null) {
    return <ErrorState title="Could not load the PRs" error={error} onRetry={reload} />;
  }
  if (data === null) return <Skeleton label="Loading PRs" rows={3} />;
  if (isNoGitHub(data)) return <p className="muted">{data.noGitHubRemote}</p>;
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
  const { data, error, reload } = useJson<PrPage | NoGitHub>(searchUrl(repo, query));
  if (error !== null) {
    return <ErrorState title="Could not search the PRs" error={error} onRetry={reload} />;
  }
  if (data === null) return <Skeleton label="Searching" rows={2} />;
  if (isNoGitHub(data)) return <p className="muted">{data.noGitHubRemote}</p>;
  const number = PR_NUMBER.exec(query)?.[1];
  const empty =
    number === undefined ? `No open PR matches “${query}”.` : `No open PR #${number} in this repo.`;
  return <PrSection title="Search results" page={data} empty={empty} opener={opener} noMatch />;
}

function PrSection({
  title,
  page,
  empty,
  opener,
  noMatch = false,
}: {
  title: string;
  page: PrPage;
  empty: string;
  opener: Opener;
  noMatch?: boolean;
}): JSX.Element {
  const { prs, total } = page;
  return (
    <section className="repo-panel pr-section">
      <h2>{title}</h2>
      {total > prs.length && (
        <p className="muted pr-count">
          Showing {prs.length} of {total}. {noMatch ? 'Narrow the search' : 'Search'} to find the
          others.
        </p>
      )}
      {prs.length === 0 ? (
        <p className={noMatch ? 'muted row' : 'muted'}>
          {noMatch && <Fox sprite={FOX_TILT} />}
          {empty}
        </p>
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
    <button disabled={opener.busy} onClick={() => opener.onOpen(pr)}>
      <strong>
        #{pr.number} {pr.title}
      </strong>{' '}
      <small>
        {opener.withSession.has(pr.number) && (
          <span className="badge status-pass pr-session">Open session</span>
        )}
        {pr.isDraft && <span className="badge pr-draft">Draft</span>}
        {prFacts(pr)}
      </small>
    </button>
  );
}
