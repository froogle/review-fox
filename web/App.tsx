import { type JSX, useEffect, useRef, useState } from 'react';

import { errorMessage } from '../shared/errors';
import { ApiError, getJson, postJson, type Repo, type Session } from './api';
import { Home } from './home/Home';
import { RecreateWorkspace } from './home/RecreateWorkspace';
import { RepoStart } from './home/RepoStart';
import { useHome } from './home/useHome';
import { recordOpened, useRouteRepo } from './home/useRouteRepo';
import { SessionView } from './session/SessionView';
import { sessionTitle } from './sessionState/sessionWords';
import { SettingsButton } from './settings/Settings';
import { useSettings } from './settings/useSettings';
import { baseName } from './ui/baseName';
import { Brand } from './ui/Brand';
import { ErrorState } from './ui/ErrorState';
import { LeaveQuestion } from './ui/LeaveQuestion';
import { currentRoute, openedFrom, type Route, useRoute } from './ui/route';
import { Skeleton } from './ui/Skeleton';
import { askLeave } from './ui/useBlockUnload';
import { useLatest } from './ui/useLatest';
import { UpdateBanner } from './update/UpdateBanner';

const HOME: Route = { screen: 'home' };

export function App(): JSX.Element {
  const home = useHome();
  const { route, go, open, back: stepBack } = useRoute();
  const startOpen = useLatest();
  const shownId = route.screen === 'session' ? route.id : null;
  const { session, setSession, problem, problemRepo, retry } = useRouteSession(shownId);
  const routeRepo = useRouteRepo(route.screen === 'repo' ? route.path : null, home.repos);
  const settingsState = useSettings();
  const codeFile = route.screen === 'session' ? route.code?.file : undefined;
  useEffect(() => {
    if (session)
      document.title = [
        ...(codeFile === undefined ? [] : [baseName(codeFile)]),
        sessionTitle(session),
        baseName(session.repo),
      ].join(' · ');
    else
      document.title =
        routeRepo.repo.state === 'found' ? baseName(routeRepo.repo.repo.path) : 'review-fox';
  }, [codeFile, routeRepo.repo, session]);
  const atHome = route.screen === 'home';
  const wasHome = useRef(atHome);
  const { reload } = home;
  useEffect(() => {
    if (atHome && !wasHome.current) reload();
    wasHome.current = atHome;
  }, [atHome, reload]);

  async function openRepo(repo: Repo) {
    const latest = startOpen();
    await recordOpened(repo);
    if (!latest()) return;
    routeRepo.arrived(repo);
    go({ screen: 'repo', path: repo.path });
  }

  function openSession(s: Session) {
    setSession(s);
    showSession(s.id);
  }

  function showSession(id: number) {
    startOpen();
    open({ screen: 'session', id }, route.screen === 'repo' ? route : HOME);
  }

  async function resumeSession(s: Session) {
    if (s.kind !== 'pr' || !s.worktreeOk) {
      openSession(s);
      return;
    }
    const latest = startOpen();
    const gone = await getJson<Session>(`/api/sessions/${s.id}`).then(
      (now) => now.status !== 'open',
      (e: unknown) => e instanceof ApiError && e.status === 404,
    );
    if (!latest()) return;
    if (gone) {
      home.removeSession(s.id);
      showSession(s.id);
      return;
    }
    const opened = await postJson<Session>('/api/sessions', { repo: s.repo, pr: s.prNumber }).catch(
      () => s,
    );
    if (latest()) openSession(opened);
  }

  async function leave(s: Session) {
    if (!(await askLeave())) return;
    if (showing(s.id)) go({ screen: 'repo', path: s.repo });
    home.reload();
  }

  function close(id: number) {
    if (!showing(id)) {
      home.reload();
      return;
    }
    const { from, back } = openedFrom();
    if (back) stepBack();
    else go(from, true);
    if (from.screen !== 'home') home.reload();
  }

  // In a session the gear sits in the session header; elsewhere at the page's top right (#36).
  const settings = <SettingsButton {...settingsState} onRepos={home.showRepos} />;
  const inSession = session?.worktreeOk === true;
  const loading = shownId !== null && session === null && problem === null;
  return (
    <>
      <UpdateBanner checkForUpdates={settingsState.settings?.checkForUpdates ?? true} />
      {screen()}
      {!inSession && !loading && settings}
      <LeaveQuestion />
    </>
  );

  function screen() {
    if (route.screen === 'session') return sessionScreen(route);
    if (route.screen === 'noSession')
      return <Placeholder says="There is no such session." onHome={() => go(HOME, true)} />;
    if (route.screen === 'unreadable')
      return (
        <Placeholder
          noun="Page"
          says={`review-fox can't read the address ${route.hash}.`}
          onHome={() => go(HOME, true)}
        />
      );

    if (route.screen === 'repo') {
      const repo = routeRepo.repo;
      if (repo.state === 'missing')
        return (
          <Placeholder
            noun="Repo"
            says={`${route.path} isn't one of the repos in your repo folders.`}
            onHome={() => go(HOME, true)}
          />
        );
      if (repo.state === 'loading' && home.reposError !== null)
        return (
          <ErrorState
            title="Could not list repos"
            error={home.reposError}
            onRetry={home.reloadRepos}
          />
        );
      if (repo.state === 'loading')
        return <Placeholder noun="Repo" says={null} onHome={() => go(HOME, true)} />;
      return (
        <RepoStart
          repo={repo.repo}
          sessions={home.sessions}
          search={route.q ?? null}
          onSearch={(q) => go({ screen: 'repo', path: route.path, ...(q !== null && { q }) })}
          onSession={openSession}
          onHome={() => go(HOME)}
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
    if (!session)
      return (
        <Placeholder
          says={problem}
          onHome={() => go(HOME, true)}
          onRetry={retry}
          repo={problemRepo}
          onRepo={(path) => go({ screen: 'repo', path }, true)}
        />
      );
    const back = () => void leave(session);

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
        onClosed={() => close(session.id)}
        onLeave={back}
      />
    );
  }
}

function showing(id: number) {
  const now = currentRoute();
  return now.screen === 'session' && now.id === id;
}

function useRouteSession(id: number | null) {
  const [session, setSession] = useState<Session | null>(null);
  const [problem, setProblem] = useState<{
    id: number;
    says: string;
    retry: boolean;
    repo?: string;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [shownId, setShownId] = useState(id);
  if (shownId !== id) {
    setShownId(id);
    if (session && session.id !== id) setSession(null);
  }
  const loadedId = session?.status === 'open' ? session.id : null;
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
            retry: false,
            repo: s.repo,
          });
      },
      (e: unknown) => {
        if (!current) return;
        const missing = e instanceof ApiError && e.status === 404;
        const says = missing
          ? `There is no session ${id}.`
          : `Could not load session ${id}: ${errorMessage(e)}`;
        setProblem({ id, says, retry: !missing });
      },
    );
    return () => {
      current = false;
    };
  }, [id, loadedId, attempt]);
  const shown = loadedId !== id && problem?.id === id;
  return {
    session: loadedId === id ? session : null,
    setSession,
    problem: shown ? problem.says : null,
    problemRepo: shown ? (problem.repo ?? null) : null,
    retry: shown && problem.retry ? () => setAttempt((n) => n + 1) : null,
  };
}

function Placeholder({
  noun = 'Session',
  says,
  onHome,
  onRetry,
  repo = null,
  onRepo,
}: {
  noun?: string;
  says: string | null;
  onHome: () => void;
  onRetry?: (() => void) | null;
  repo?: string | null;
  onRepo?: (path: string) => void;
}) {
  const [announced, setAnnounced] = useState<string | null>(null);
  useEffect(() => setAnnounced(says), [says]);
  return (
    <main>
      <p className="home-brand">
        <Brand />
      </p>
      {says === null ? (
        <Skeleton label={`Loading ${noun.toLowerCase()}`} rows={3} />
      ) : (
        <h1>{noun} not available</h1>
      )}
      <p role="alert">{announced}</p>
      <div className="row">
        {onRetry && <button onClick={onRetry}>Retry</button>}
        {says !== null && <button onClick={onHome}>All repos</button>}
        {says !== null && repo !== null && onRepo && (
          <button onClick={() => onRepo(repo)}>Back to {baseName(repo)}</button>
        )}
      </div>
    </main>
  );
}
