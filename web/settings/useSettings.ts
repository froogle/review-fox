import { useEffect, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { getJson, putJson, type Settings } from '../api';
import { writeStored } from '../ui/stored';

// Theme and text size apply at once and are cached in localStorage so web/index.html's inline
// script can apply them before first paint (keep CACHE_KEY in sync there); the server
// (GET/PUT /api/settings) is the source of truth.

const CACHE_KEY = 'review-fox.settings';

export function applyAppearance(theme: string, fontScale: number): void {
  document.documentElement.dataset['theme'] = theme;
  document.documentElement.style.setProperty('--font-scale', String(fontScale));
}

function cache(theme: string, fontScale: number) {
  // If storage is blocked, the server copy still applies after load.
  writeStored(CACHE_KEY, JSON.stringify({ theme, fontScale }));
}

export const put = (patch: Partial<Settings>): Promise<Settings> =>
  putJson<Settings>('/api/settings', patch);

export type SettingsPatch =
  { theme: string } | { fontScale: number } | { checkForUpdates: boolean };

export interface SettingsState {
  settings: Settings | null;
  setSettings: (s: Settings) => void;
  error: string | null;
  loadError: string | null;
  reload: () => void;
  change: (patch: SettingsPatch) => void;
}

// The settings, from the server; `change` applies a new theme or text size and saves it. The app
// holds the one copy (#34) and hands it to the gear.
export function useSettings(): SettingsState {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    getJson<Settings>('/api/settings').then(
      (s) => {
        setSettings(s);
        setLoadError(null);
        applyAppearance(s.theme, s.fontScale);
        cache(s.theme, s.fontScale);
      },
      (e: unknown) => setLoadError(errorMessage(e)),
    );
  }, [attempt]);

  function reload() {
    setLoadError(null);
    setAttempt((n) => n + 1);
  }

  // Theme, text size and Check for updates: apply straight away, then save.
  function change(patch: SettingsPatch) {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    applyAppearance(next.theme, next.fontScale);
    cache(next.theme, next.fontScale);
    setError(null);
    put(patch).catch((e: unknown) => setError(`Could not save: ${errorMessage(e)}`));
  }

  return { settings, setSettings, error, loadError, reload, change };
}
