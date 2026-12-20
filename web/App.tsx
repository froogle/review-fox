import { type JSX, useEffect, useState } from 'react';

import { errorMessage } from '../shared/errors';
import { ApiError, getJson, postJson, type Repo, type Session } from './api';
import { Home } from './home/Home';
import { RecreateWorkspace } from './home/RecreateWorkspace';
import { RepoStart } from './home/RepoStart';
import { useHome } from './home/useHome';
import { SessionView } from './session/SessionView';
import { SettingsButton } from './settings/Settings';
import { useSettings } from './settings/useSettings';
import { baseName } from './ui/baseName';
import { currentRoute, type Route, useRoute } from './ui/route';
import { Skeleton } from './ui/Skeleton';
import { useLatest } from './ui/useLatest';
import { UpdateBanner } from './update/UpdateBanner';

const HOME: Route = { screen: 'home' };

// Which screen shows is the URL's (#73): clicks write it, and a reload or Back reads it.
export function App(): JSX.Element {
  const home = useHome();
  const { route, go } = useRoute();
  const startOpen = useLatest();
  const [from, setFrom] = useState<Route>(HOME);
  const shownId = route.screen === 'session' ? route.id : null;
  const { session, setSession, problem } = useRouteSession(shownId);
  const settingsState = useSettings();

  // Only the latest click on home may land: a repo or session opened since wins over this one.
  async function openRepo(repo: Repo) {
    const latest = startOpen();
    await postJson('/api/repos/open', { path: repo.path }).catch(() => {
      // Only records it as recently opened: open the repo even if that fails.
    });
    if (latest()) go({ screen: 'repo', path: repo.path });
  }

  function openSession(s: Session) {
    startOpen();
    setFrom(route.screen === 'repo' ? route : HOME);
    setSession(s);
    go({ screen: 'session', id: s.id });
  }

  // A PR session from home's Open sessions list is opened again on the server first, which
  // rebases and reviews it if the PR has new commits (#77), so the screen opens with the rebase
  // already showing.
  async function resumeSession(s: Session) {
    if (s.kind !== 'pr' || !s.worktreeOk) {
      openSession(s);
      return;
    }
    const latest = startOpen();
    const opened = await postJson<Session>('/api/sessions', { repo: s.repo, pr: s.prNumber }).catch(
      // Open it as listed: its banner still offers the rebase.
      () => s,
    );
    if (latest()) openSession(opened);
  }

  function leave(id: number, to: Route) {
    const now = currentRoute();
    if (now.screen === 'session' && now.id === id) go(to);
    home.reload();
  }

  function goHome() {
    go(HOME);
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
    if (route.screen === 'session') return sessionScreen(route);

    if (route.screen === 'repo') {
      // Named from the repo list once it has loaded, else from its path (a reload).
      const repo = home.repos?.find((r) => r.path === route.path) ?? {
        path: route.path,
        name: baseName(route.path),
        lastOpened: null,
      };
      return (
        <RepoStart
          repo={repo}
          sessions={home.sessions}
          search={route.q ?? null}
          onSearch={(q) => go({ screen: 'repo', path: route.path, ...(q !== null && { q }) })}
          onSession={openSession}
          onHome={goHome}
        />
      );
    }

    return (
      <Home
        home={home}
        settings={settingsState.settings}
        onSettings={settingsState.setSettings}
        onRepo={(repo) => void openRepo(repo)}
        onSession={(s) => void resumeSession(s)}
      />
    );
  }

  function sessionScreen({ code, view }: Extract<Route, { screen: 'session' }>) {
    if (problem !== null) return <SessionProblem says={problem} onHome={goHome} />;
    if (!session) return <Skeleton label="Loading session" rows={3} />;
    const back = () => leave(session.id, { screen: 'repo', path: session.repo });

    if (!session.worktreeOk)
      return (
        <RecreateWorkspace
          session={session}
          onSession={(s) => {
            setSession(s);
            go({ screen: 'session', id: s.id }, true);
          }}
          onLeave={back}
        />
      );

    return (
      <SessionView
        session={session}
        settings={settings}
        codeAt={code ?? null}
        onCodeAt={(at, replace) =>
          go(
            { screen: 'session', id: session.id, ...(view && { view }), ...(at && { code: at }) },
            replace,
          )
        }
        view={view ?? 'comments'}
        onView={(to) =>
          go({ screen: 'session', id: session.id, ...(to === 'diagram' && { view: to }) })
        }
        onSession={(s) => setSession((shown) => (shown?.id === s.id ? s : shown))}
        onClosed={() => leave(session.id, from)}
        onLeave={back}
      />
    );
  }
}

// The session the URL names: the one handed over by a click, else loaded by its id (a reload, a
// bookmark, Back or Forward). Dropped when the URL moves off it, so coming back loads it afresh.
// Not useJson: a session handed over needs no load, a loaded one is replaced as it changes
// (setSession), and a 404 or a closed session is said in its own words.
function useRouteSession(id: number | null) {
  const [session, setSession] = useState<Session | null>(null);
  // Why the session the URL names can't be shown, said plainly.
  const [problem, setProblem] = useState<{ id: number; says: string } | null>(null);
  const [shownId, setShownId] = useState(id);
  if (shownId !== id) {
    setShownId(id);
    if (session && session.id !== id) setSession(null);
  }
  const loadedId = session?.id ?? null;
  useEffect(() => {
    if (id === null || loadedId === id) return;
    let current = true;
    getJson<Session>(`/api/sessions/${id}`).then(
      (s) => {
        if (!current) return;
        if (s.status === 'open') setSession(s);
        else
          setProblem({
            id,
            says: `Session ${id} ${s.status === 'closed' ? 'was closed' : "isn't open"}.`,
          });
      },
      (e: unknown) => {
        if (!current) return;
        const missing = e instanceof ApiError && e.status === 404;
        const says = missing
          ? `There is no session ${id}.`
          : `Could not load session ${id}: ${errorMessage(e)}`;
        setProblem({ id, says });
      },
    );
    return () => {
      current = false;
    };
  }, [id, loadedId]);
  return {
    session: session?.id === id ? session : null,
    setSession,
    problem: loadedId !== id && problem?.id === id ? problem.says : null,
  };
}

// A session URL that can't be shown (#73): said plainly, with the way back to the repo list.
function SessionProblem({ says, onHome }: { says: string; onHome: () => void }) {
  return (
    <main>
      <h1>Session not available</h1>
      <p role="alert">{says}</p>
      <button onClick={onHome}>All repos</button>
    </main>
  );
}
