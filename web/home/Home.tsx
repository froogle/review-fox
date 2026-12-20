import type { JSX } from 'react';

import { FOX_PEEK } from '../../shared/foxSprites';
import type { Repo, Session, Settings } from '../api';
import { Brand } from '../ui/Brand';
import { Credit } from '../ui/Credit';
import { ErrorState } from '../ui/ErrorState';
import { Fox } from '../ui/Fox';
import { Skeleton } from '../ui/Skeleton';
import { RepoList } from './RepoList';
import { ScanFolders } from './ScanFolders';
import { SessionCard } from './SessionCard';
import type { HomeState } from './useHome';

// The home screen: the open sessions, and the repos to start one from.
export function Home({
  home,
  settings,
  onSettings,
  onRepo,
  onSession,
}: {
  home: HomeState;
  settings: Settings | null; // null until loaded
  onSettings: (s: Settings) => void;
  onRepo: (repo: Repo) => void;
  onSession: (session: Session) => void;
}): JSX.Element {
  const { sessions, sessionsError } = home;
  return (
    <main className="home">
      <p className="home-brand">
        <Brand />
      </p>
      {sessionsError !== null && (
        <p role="alert">Could not list the open sessions: {sessionsError}</p>
      )}
      {sessions.length > 0 && (
        <>
          <h2>Open sessions</h2>
          <ul aria-label="Open sessions" className="rows card-grid sessions">
            {sessions.map((s) => (
              <SessionCard
                key={s.id}
                session={s}
                onOpen={() => onSession(s)}
                onClosed={() => home.removeSession(s.id)}
              />
            ))}
          </ul>
        </>
      )}
      <h1>Pick a repo</h1>
      {settings && (
        <ScanFolders
          settings={settings}
          onSaved={onSettings}
          onRepos={home.showRepos}
          refreshing={home.refreshing}
          onRefresh={home.reloadRepos}
        />
      )}
      <Repos home={home} onRepo={onRepo} />
      <Credit />
    </main>
  );
}

// The skeleton shows only before the first list; after that a failed reload shows its error above
// the list it kept (#37).
function Repos({ home, onRepo }: { home: HomeState; onRepo: (repo: Repo) => void }) {
  const { repos, reposError } = home;
  if (repos === null && reposError === null) {
    return <Skeleton label="Loading repos" rows={3} />;
  }
  return (
    <>
      {reposError !== null && (
        <ErrorState title="Could not list repos" error={reposError} onRetry={home.reloadRepos} />
      )}
      {repos?.length === 0 && (
        <div className="empty-state">
          <Fox sprite={FOX_PEEK} />
          <strong>No git repos found under these folders.</strong>
        </div>
      )}
      {repos && repos.length > 0 && <RepoList repos={repos} onOpen={onRepo} />}
    </>
  );
}
