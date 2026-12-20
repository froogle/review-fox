import { useEffect, useState } from 'react';

import { postJson, type Repo } from '../api';

interface Arrival {
  path: string | null;
  repo: Repo | null | undefined;
}

const openOnRecordFailure = (): void => undefined;

export function recordOpened(repo: Repo): Promise<unknown> {
  return postJson('/api/repos/open', { path: repo.path }).catch(openOnRecordFailure);
}

export function useRouteRepo(
  path: string | null,
  repos: Repo[] | null,
): { repo: Repo | null | undefined; arrived: (repo: Repo) => void } {
  const [arrival, setArrival] = useState<Arrival>({ path, repo: undefined });
  if (arrival.path !== path) setArrival({ path, repo: undefined });
  const repo = arrival.path === path ? arrival.repo : undefined;
  useEffect(() => {
    if (path === null || repos === null || repo !== undefined) return;
    const found = repos.find((r) => r.path === path) ?? null;
    setArrival({ path, repo: found });
    if (found) void recordOpened(found);
  }, [path, repos, repo]);
  return {
    repo,
    arrived: (opened: Repo) => setArrival({ path: opened.path, repo: opened }),
  };
}
