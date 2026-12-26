import { type JSX, useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import type { Repo, Settings } from '../api';
import { ErrorState } from '../ui/ErrorState';
import { Spinner } from '../ui/Spinner';
import { TextSize, ThemeGrid } from './Appearance';
import { RepoFolders } from './RepoFolders';
import { applyAppearance, type SettingsPatch, type SettingsState } from './useSettings';

// Settings (#27): the gear at the top right of every screen opens a panel with text size,
// colour theme and the folders scanned for repos.

// The gear and its popover; the settings themselves come from useSettings, held by the app.
export function SettingsButton({
  settings,
  setSettings,
  error,
  loadError,
  reload,
  change,
  onRepos,
}: SettingsState & { onRepos: (repos: Repo[]) => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const gear = useRef<HTMLButtonElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const outside = useEffectEvent((e: PointerEvent) => {
    if (!(e.target instanceof Node) || !dock.current?.contains(e.target)) close(false);
  });
  useEffect(() => {
    if (!open) return;
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function close(refocus = true) {
    setOpen(false);
    if (settings) applyAppearance(settings.theme, settings.fontScale); // drop any hover preview
    if (refocus) gear.current?.focus();
  }

  let body: JSX.Element;
  if (settings !== null)
    body = (
      <SettingsSections
        settings={settings}
        onChange={change}
        onSaved={setSettings}
        onRepos={onRepos}
      />
    );
  else if (loadError === null)
    body = (
      <p className="muted">
        <Spinner /> Loading settings…
      </p>
    );
  else body = <ErrorState title="Could not load settings" error={loadError} onRetry={reload} />;

  return (
    <div className="settings-dock" ref={dock}>
      {open && (
        <div
          role="dialog"
          id={panelId}
          aria-label="Settings"
          className="settings-panel"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              close();
            }
          }}
        >
          <div className="settings-head">
            <h2>Settings</h2>
            <button
              className="btn-subtle"
              aria-label="Close settings"
              onClick={() => close()}
              autoFocus
            >
              ✕
            </button>
          </div>
          {error !== null && <p role="alert">{error}</p>}
          {body}
        </div>
      )}
      <button
        ref={gear}
        className="settings-gear"
        aria-label="Settings"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <GearIcon />
      </button>
    </div>
  );
}

// The panel's sections: text size, theme (hovering or focusing a swatch previews it), repos and
// the update check.
function SettingsSections({
  settings,
  onChange,
  onSaved,
  onRepos,
}: {
  settings: Settings;
  onChange: (patch: SettingsPatch) => void;
  onSaved: (s: Settings) => void;
  onRepos: (repos: Repo[]) => void;
}) {
  return (
    <>
      <TextSize scale={settings.fontScale} onChange={(fontScale) => onChange({ fontScale })} />
      <ThemeGrid
        selected={settings.theme}
        onPick={(theme) => onChange({ theme })}
        onPreview={(theme) => applyAppearance(theme ?? settings.theme, settings.fontScale)}
      />
      <RepoFolders settings={settings} onSaved={onSaved} onRepos={onRepos} />
      <label className="row">
        <input
          type="checkbox"
          checked={settings.checkForUpdates}
          onChange={(e) => onChange({ checkForUpdates: e.target.checked })}
        />
        Check for updates
      </label>
      <p className="muted">review-fox v{settings.version}</p>
    </>
  );
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        fill="currentColor"
        d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3.3h-4l-.4 2.6a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1l.4 2.6h4l.4-2.6a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"
        transform="translate(-1 0)"
      />
    </svg>
  );
}
