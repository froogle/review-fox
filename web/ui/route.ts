import { useCallback, useEffect, useMemo, useState } from 'react';

// A file and line in a session's full-screen code view.
export interface CodeAt {
  file: string;
  line: number;
}

// The screen a URL shows (#73): the repo list, a repo's page, a session, or a session's
// full-screen code view at a file and line.
export type Route =
  | { screen: 'home' }
  | { screen: 'repo'; path: string }
  | { screen: 'session'; id: number; code?: CodeAt };

// The hash of a screen's URL: `#/repo/<path>`, `#/session/<id>`, `#/session/<id>/code?file=…&line=…`.
function routeHash(route: Route): string {
  if (route.screen === 'home') return '#/';
  if (route.screen === 'repo') return `#/repo/${encodeURIComponent(route.path)}`;
  const at = `#/session/${route.id}`;
  if (!route.code) return at;
  return `${at}/code?${new URLSearchParams({ file: route.code.file, line: String(route.code.line) }).toString()}`;
}

// Any hash that isn't a screen's (a malformed one included) is the repo list.
function parseRoute(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#/, '').split('?', 2);
  const repo = /^\/repo\/(?<path>.+)$/.exec(path)?.groups?.['path'];
  if (repo !== undefined) {
    try {
      return { screen: 'repo', path: decodeURIComponent(repo) };
    } catch {
      return { screen: 'home' };
    }
  }
  const session = /^\/session\/(?<id>\d+)(?<code>\/code)?$/.exec(path)?.groups;
  if (session === undefined) return { screen: 'home' };
  const id = Number(session['id']);
  const params = new URLSearchParams(query);
  const file = params.get('file') ?? '';
  if (file === '' || session['code'] === undefined) return { screen: 'session', id };
  const line = Number(params.get('line'));
  return {
    screen: 'session',
    id,
    code: { file, line: line > 0 && Number.isSafeInteger(line) ? line : 1 },
  };
}

// The screen the URL shows now: for a reply that may come after the user has moved on.
export const currentRoute = (): Route => parseRoute(window.location.hash);

export interface Router {
  route: Route;
  // Shows a screen and writes its URL: a new history entry, or with `replace` the current one.
  go: (to: Route, replace?: boolean) => void;
}

// The app's small hash router: the URL is read on load and on Back / Forward (or an edited hash),
// and written by `go`.
export function useRoute(): Router {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const read = () => setHash(window.location.hash);
    window.addEventListener('popstate', read);
    window.addEventListener('hashchange', read);
    return () => {
      window.removeEventListener('popstate', read);
      window.removeEventListener('hashchange', read);
    };
  }, []);
  const go = useCallback((to: Route, replace = false) => {
    const next = routeHash(to);
    if (next === window.location.hash) return;
    if (replace) window.history.replaceState(null, '', next);
    else window.history.pushState(null, '', next);
    setHash(next);
  }, []);
  const route = useMemo(() => parseRoute(hash), [hash]);
  return { route, go };
}
