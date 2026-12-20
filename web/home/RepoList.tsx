import { type JSX, useState } from 'react';

import { FOX_TILT } from '../../shared/foxSprites';
import type { Repo } from '../api';
import { Fox } from '../ui/Fox';
import { fuzzyMatch } from './fuzzy';

// The scanned repos under a filter box. The filter lives here, so leaving the picker resets it.
export function RepoList({
  repos,
  onOpen,
}: {
  repos: Repo[];
  onOpen: (repo: Repo) => void;
}): JSX.Element {
  const [filter, setFilter] = useState('');
  const shown = repos.filter((repo) => fuzzyMatch(filter, repo.name));
  return (
    <>
      <input
        type="search"
        aria-label="Filter repos"
        placeholder="Filter by name"
        className="repo-filter"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {shown.length === 0 ? (
        <p role="status" className="empty-state">
          <Fox sprite={FOX_TILT} />
          No repos match '{filter}'
        </p>
      ) : (
        <ul aria-label="Repos" className="rows card-grid repos">
          {shown.map((repo) => (
            <li key={repo.path}>
              <button onClick={() => onOpen(repo)}>
                <strong>{repo.name}</strong>{' '}
                <small className="mono truncate-start">{repo.path}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
