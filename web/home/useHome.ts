import { useCallback, useEffect, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { getJson, type Repo, type Session } from '../api';
import { useLatest } from '../ui/useLatest';

export interface HomeState {
  repos: Repo[] | null; // null until the first list
  reposError: string | null;
  refreshing: boolean;
  sessions: Session[];
  sessionsError: string | null;
  reload: () => void;
  reloadRepos: () => void;
  showRepos: (list: Repo[]) => void;
  removeSession: (id: number) => void;
}

// The home screen's repos and open sessions. App holds them, so they are still there when you come
// back from a repo or a session.
export function useHome(): HomeState {
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [reposError, setReposError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const startRepos = useLatest();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const startSessions = useLatest();

  // Keeps the current list on screen while it reloads (#37). Only the latest request may land: a
  // reload or a folder save that started later wins over one still in flight.
  const reloadRepos = useCallback(() => {
    const latest = startRepos();
    setReposError(null);
    setRefreshing(true);
    getJson<Repo[]>('/api/repos')
      .then(
        (list) => latest() && setRepos(list),
        (e: unknown) => latest() && setReposError(errorMessage(e)),
      )
      .finally(() => latest() && setRefreshing(false));
  }, [startRepos]);

  function showRepos(list: Repo[]) {
    startRepos();
    setRepos(list);
    setReposError(null);
    setRefreshing(false);
  }

  const reloadSessions = useCallback(() => {
    const latest = startSessions();
    setSessionsError(null);
    getJson<Session[]>('/api/sessions').then(
      (list) => latest() && setSessions(list),
      (e: unknown) => latest() && setSessionsError(errorMessage(e)),
    );
  }, [startSessions]);

  const reload = useCallback(() => {
    reloadRepos();
    reloadSessions();
  }, [reloadRepos, reloadSessions]);

  useEffect(reload, [reload]);

  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && reloadSessions();
    window.addEventListener('focus', reloadSessions);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', reloadSessions);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reloadSessions]);

  const removeSession = (id: number) => setSessions((list) => list.filter((x) => x.id !== id));

  return {
    repos,
    reposError,
    refreshing,
    sessions,
    sessionsError,
    reload,
    reloadRepos,
    showRepos,
    removeSession,
  };
}
