import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { unsavedText } from './useBlockUnload';

export interface CodeAt {
  file: string;
  line: number;
}

export type Route =
  | { screen: 'home' }
  | { screen: 'repo'; path: string; q?: string }
  | { screen: 'session'; id: number; view?: 'diagram'; code?: CodeAt };

export const NO_SUCH_SESSION = 0;

function routeHash(route: Route): string {
  if (route.screen === 'home') return '#/';
  if (route.screen === 'repo') {
    const at = `#/repo/${encodeURIComponent(route.path)}`;
    return route.q === undefined ? at : `${at}?${new URLSearchParams({ q: route.q }).toString()}`;
  }
  const at = `#/session/${route.id}${route.view ? '/diagram' : ''}`;
  if (!route.code) return at;
  return `${at}/code?${new URLSearchParams({ file: route.code.file, line: String(route.code.line) }).toString()}`;
}

function parseRoute(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#/, '').split('?', 2);
  const repo = /^\/repo\/(?<path>.+)$/.exec(path)?.groups?.['path'];
  if (repo !== undefined) {
    try {
      const q = new URLSearchParams(query).get('q') ?? '';
      return { screen: 'repo', path: decodeURIComponent(repo), ...(q !== '' && { q }) };
    } catch {
      return { screen: 'home' };
    }
  }
  const session = /^\/session\/(?<id>[^/]*)(?<view>\/diagram)?(?<code>\/code)?$/.exec(path)?.groups;
  if (session === undefined) return { screen: 'home' };
  const id = Number(session['id']);
  const shown = {
    screen: 'session' as const,
    id: /^[1-9]\d*$/.test(session['id'] ?? '') && Number.isSafeInteger(id) ? id : NO_SUCH_SESSION,
    ...(session['view'] !== undefined && { view: 'diagram' as const }),
  };
  const params = new URLSearchParams(query);
  const file = params.get('file') ?? '';
  if (file === '' || session['code'] === undefined) return shown;
  const line = Number(params.get('line'));
  return { ...shown, code: { file, line: line > 0 && Number.isSafeInteger(line) ? line : 1 } };
}

export const currentRoute = (): Route => parseRoute(window.location.hash);

const here = () => ({
  hash: window.location.hash,
  url: window.location.href,
  state: window.history.state as unknown,
});

export interface Router {
  route: Route;
  go: (to: Route, replace?: boolean) => void;
}

export function useRoute(): Router {
  const [hash, setHash] = useState(() => window.location.hash);
  const shown = useRef(here());
  useEffect(() => {
    const read = () => {
      if (window.location.hash === shown.current.hash) return;
      if (
        unsavedText() &&
        !window.confirm('Leave this screen? Text you have not saved will be lost.')
      ) {
        window.history.pushState(shown.current.state, '', shown.current.url);
        return;
      }
      shown.current = here();
      setHash(shown.current.hash);
    };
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
    shown.current = here();
    setHash(next);
  }, []);
  const route = useMemo(() => parseRoute(hash), [hash]);
  return { route, go };
}
