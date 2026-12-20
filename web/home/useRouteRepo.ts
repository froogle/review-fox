import { useEffect, useState } from 'react';

import { postJson, type Repo } from '../api';

type RouteRepo = { state: 'loading' } | { state: 'missing' } | { state: 'found'; repo: Repo };

const LOADING: RouteRepo = { state: 'loading' };

interface Arrival {
  path: string | null;
  repo: RouteRepo;
}

const openOnRecordFailure = (): void => undefined;

export function recordOpened(repo: Repo): Promise<unknown> {
  return postJson('/api/repos/open', { path: repo.path }).catch(openOnRecordFailure);
}

export function useRouteRepo(
  path: string | null,
  repos: Repo[] | null,
): { repo: RouteRepo; arrived: (repo: Repo) => void } {
  const [arrival, setArrival] = useState<Arrival>({ path, repo: LOADING });
  if (arrival.path !== path) setArrival({ path, repo: LOADING });
  const repo = arrival.path === path ? arrival.repo : LOADING;
  useEffect(() => {
    if (path === null || repos === null || repo.state !== 'loading') return;
    const found = repos.find((r) => r.path === path);
    setArrival({ path, repo: found ? { state: 'found', repo: found } : { state: 'missing' } });
    if (found) void recordOpened(found);
  }, [path, repos, repo]);
  return {
    repo,
    arrived: (opened: Repo) =>
      setArrival({ path: opened.path, repo: { state: 'found', repo: opened } }),
  };
}
