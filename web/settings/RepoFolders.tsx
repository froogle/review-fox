import { type JSX, type SubmitEvent, useId, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { ApiError, getJson, type Repo, type Settings } from '../api';
import { Spinner } from '../ui/Spinner';
import { put } from './useSettings';

// The saved folders and depth, for telling when they change.
function folders(s: Settings): string {
  return `${s.roots.join('\n')}\n${s.scanDepth}`;
}

// The repo-folder form; also shown on the picker under Change (#36).
export function RepoFolders({
  settings,
  onSaved,
  onRepos,
}: {
  settings: Settings;
  onSaved: (s: Settings) => void;
  onRepos: (repos: Repo[]) => void;
}): JSX.Element {
  const [roots, setRoots] = useState(settings.roots.join('\n'));
  const [depth, setDepth] = useState(String(settings.scanDepth));
  const [busy, setBusy] = useState<'save' | 'scan' | null>(null);
  const [error, setError] = useState<{ field?: string | undefined; message: string } | null>(null);
  const [found, setFound] = useState<string | null>(null);
  // The form shows the folders as last saved (#27). Saved elsewhere (the other folder form), they
  // also drop this form's old result; this form's own save keeps its result.
  const [shown, setShown] = useState(folders(settings));
  function show(s: Settings) {
    setShown(folders(s));
    setRoots(s.roots.join('\n'));
    setDepth(String(s.scanDepth));
  }
  if (shown !== folders(settings)) {
    show(settings);
    setError(null);
    setFound(null);
  }
  const headingId = useId();
  const helpId = useId();

  async function rescan() {
    const repos = await getJson<Repo[]>('/api/repos');
    onRepos(repos);
    setFound(`Found ${repos.length} repo${repos.length === 1 ? '' : 's'}`);
  }

  async function run(kind: 'save' | 'scan', work: () => Promise<void>) {
    if (busy !== null) return;
    setBusy(kind);
    setError(null);
    setFound(null);
    try {
      await work();
    } catch (e) {
      setError({
        field:
          e instanceof ApiError && typeof e.data['field'] === 'string'
            ? e.data['field']
            : undefined,
        message: errorMessage(e),
      });
    } finally {
      setBusy(null);
    }
  }

  function save(e: SubmitEvent) {
    e.preventDefault();
    const list = roots
      .split('\n')
      .map((r) => r.trim())
      .filter(Boolean);
    void run('save', async () => {
      const saved = await put({ roots: list, scanDepth: Number(depth) });
      show(saved);
      onSaved(saved);
      await rescan();
    });
  }

  return (
    <section className="settings-section" aria-labelledby={headingId}>
      <h3 id={headingId}>Repos</h3>
      <form className="stack" onSubmit={save}>
        <label className="stack">
          <span>Repo folders</span>
          <textarea
            rows={2}
            className="mono"
            value={roots}
            spellCheck={false}
            aria-invalid={error?.field === 'roots' || undefined}
            aria-describedby={helpId}
            onChange={(e) => setRoots(e.target.value)}
          />
        </label>
        <small id={helpId} className="muted">
          Absolute paths, one per line. Only git repos inside these folders are listed.
        </small>
        <label className="row">
          <span className="grow">Folder depth to search</span>
          <input
            type="number"
            min={1}
            max={6}
            value={depth}
            aria-invalid={error?.field === 'scanDepth' || undefined}
            onChange={(e) => setDepth(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error.message}</p>}
        {found !== null && <p role="status">{found}</p>}
        {/* aria-disabled, not disabled: a disabled button would drop keyboard focus. */}
        <div className="row">
          <button type="submit" aria-disabled={busy !== null}>
            {busy === 'save' && <Spinner />} Save folders
          </button>
          <button
            type="button"
            aria-disabled={busy !== null}
            onClick={() => void run('scan', rescan)}
          >
            {busy === 'scan' && <Spinner />} Rescan
          </button>
        </div>
      </form>
    </section>
  );
}
