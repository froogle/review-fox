import { type JSX, useState } from 'react';

import { postJson, type Repo, type Session } from './api';
import { Home } from './home/Home';
import { RecreateWorkspace } from './home/RecreateWorkspace';
import { RepoStart } from './home/RepoStart';
import { useHome } from './home/useHome';
import { SessionView } from './session/SessionView';
import { SettingsButton } from './settings/Settings';
import { useSettings } from './settings/useSettings';
import { useLatest } from './ui/useLatest';
import { UpdateBanner } from './update/UpdateBanner';

export function App(): JSX.Element {
  const home = useHome();
  const [current, setCurrent] = useState<Repo | null>(null);
  const startOpen = useLatest();
  const [session, setSession] = useState<Session | null>(null);
  const settingsState = useSettings();

  // Only the latest click on home may land: a repo or session opened since wins over this one.
  async function openRepo(repo: Repo) {
    const latest = startOpen();
    await postJson('/api/repos/open', { path: repo.path }).catch(() => {
      // Only records it as recently opened: open the repo even if that fails.
    });
    if (latest()) setCurrent(repo);
  }

  function openSession(s: Session) {
    startOpen();
    setSession(s);
  }

  // Back to where the session was opened from: `current` is only set if that was a repo's screen.
  // A reply (a close, rebase progress) can come after the user has left and opened another session,
  // so it only changes the screen while its own session is on it.
  function leave(id: number) {
    setSession((shown) => (shown?.id === id ? null : shown));
    home.reload();
  }

  // In a session the gear sits in the session header; elsewhere at the page's top right (#36).
  const settings = <SettingsButton {...settingsState} onRepos={home.showRepos} />;
  const inSession = session?.worktreeOk === true;
  return (
    <>
      <UpdateBanner checkForUpdates={settingsState.settings?.checkForUpdates ?? true} />
      {screen()}
      {!inSession && settings}
    </>
  );

  function screen() {
    if (session && !session.worktreeOk)
      return (
        <RecreateWorkspace
          session={session}
          onSession={setSession}
          onLeave={() => leave(session.id)}
        />
      );

    if (session) {
      return (
        <SessionView
          session={session}
          settings={settings}
          onSession={(s) => setSession((shown) => (shown?.id === s.id ? s : shown))}
          onClosed={() => leave(session.id)}
          onLeave={() => leave(session.id)}
        />
      );
    }

    if (current) {
      return (
        <RepoStart
          repo={current}
          onSession={setSession}
          onHome={() => {
            setCurrent(null);
            home.reload();
          }}
        />
      );
    }

    return (
      <Home
        home={home}
        settings={settingsState.settings}
        onSettings={settingsState.setSettings}
        onRepo={(repo) => void openRepo(repo)}
        onSession={openSession}
      />
    );
  }
}
