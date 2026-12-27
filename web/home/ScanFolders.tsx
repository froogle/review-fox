import { type JSX, useState } from 'react';

import type { Repo, Settings } from '../api';
import { RepoFolders } from '../settings/RepoFolders';
import { Spinner } from '../ui/Spinner';

const dot = <span className="scan-dot"> · </span>;

// Which folders the list was scanned from; Change opens the Settings folder form in place.
export function ScanFolders({
  settings,
  onSaved,
  onRepos,
  refreshing,
  onRefresh,
}: {
  settings: Settings;
  onSaved: (s: Settings) => void;
  onRepos: (repos: Repo[]) => void;
  refreshing: boolean;
  onRefresh: () => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <p className="scan-folders">
        <span>
          {settings.roots.length === 0 ? (
            'No repo folders set'
          ) : (
            <>
              Scanning {settings.roots.join(', ')}
              {dot}depth {settings.scanDepth}
            </>
          )}
        </span>
        {dot}
        <button className="btn-subtle" aria-expanded={open} onClick={() => setOpen(!open)}>
          Change
        </button>
        {settings.roots.length > 0 && (
          <>
            {dot}
            {/* aria-disabled, not disabled: a disabled button would drop keyboard focus. */}
            <button
              className="btn-subtle"
              aria-disabled={refreshing}
              onClick={() => !refreshing && onRefresh()}
            >
              {refreshing && (
                <>
                  <Spinner />{' '}
                </>
              )}
              Refresh
            </button>
          </>
        )}
      </p>
      {open && <RepoFolders settings={settings} onSaved={onSaved} onRepos={onRepos} />}
    </>
  );
}
