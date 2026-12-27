import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { askLeave, askViewChange, holdsText, questionOpen } from './useBlockUnload';

export interface CodeAt {
  file: string;
  line: number;
}

export type Route =
  | { screen: 'home' }
  | { screen: 'repo'; path: string; q?: string }
  | { screen: 'session'; id: number; view?: 'diagram'; code?: CodeAt }
  | { screen: 'noSession' }
  | { screen: 'unreadable'; hash: string };

function routeHash(route: Route): string {
  if (route.screen === 'home') return '#/';
  if (route.screen === 'repo') {
    const at = `#/repo/${encodeURIComponent(route.path)}`;
    return route.q === undefined ? at : `${at}?${new URLSearchParams({ q: route.q }).toString()}`;
  }
  if (route.screen === 'noSession') return '#/session/';
  if (route.screen === 'unreadable') return route.hash;
  const at = `#/session/${route.id}${route.view ? '/diagram' : ''}`;
  if (!route.code) return at;
  return `${at}/code?${new URLSearchParams({ file: route.code.file, line: String(route.code.line) }).toString()}`;
}

function parseRoute(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#/, '').split('?', 2);
  if (path === '' || path === '/') return { screen: 'home' };
  const unreadable = { screen: 'unreadable' as const, hash };
  const repo = /^\/repo\/(?<path>.+)$/.exec(path)?.groups?.['path'];
  if (repo !== undefined) {
    try {
      const q = new URLSearchParams(query).get('q') ?? '';
      return {
        screen: 'repo',
        path: decodeURIComponent(repo).replace(/(?<=.)\/$/, ''),
        ...(q !== '' && { q }),
      };
    } catch {
      return unreadable;
    }
  }
  const session = /^\/session\/(?<id>[^/]*)(?<view>\/diagram)?(?<code>\/code)?$/.exec(path)?.groups;
  if (session === undefined) return unreadable;
  const id = Number(session['id']);
  if (!/^[1-9]\d*$/.test(session['id'] ?? '') || !Number.isSafeInteger(id))
    return { screen: 'noSession' };
  const shown = {
    screen: 'session' as const,
    id,
    ...(session['view'] !== undefined && { view: 'diagram' as const }),
  };
  const params = new URLSearchParams(query);
  const file = params.get('file') ?? '';
  if (file === '' || session['code'] === undefined) return shown;
  const line = Number(params.get('line'));
  return { ...shown, code: { file, line: line > 0 && Number.isSafeInteger(line) ? line : 1 } };
}

const sessionOf = (hash: string) => {
  const route = parseRoute(hash);
  return route.screen === 'session' ? route.id : null;
};

const isViewChange = (from: string): boolean => {
  const session = sessionOf(from);
  return session !== null && session === sessionOf(window.location.hash);
};

export const currentRoute = (): Route => parseRoute(window.location.hash);

interface Opened {
  from: Route;
  back: boolean;
}

export function openedFrom(): Opened {
  const state: unknown = window.history.state;
  const home = { from: { screen: 'home' as const }, back: false };
  if (
    typeof state !== 'object' ||
    state === null ||
    !('from' in state) ||
    typeof state.from !== 'string' ||
    !('back' in state) ||
    typeof state.back !== 'boolean'
  )
    return home;
  const from = parseRoute(state.from);
  const valid =
    (from.screen === 'home' || from.screen === 'repo') && routeHash(from) === state.from;
  return valid ? { from, back: state.back } : home;
}

function carriedState(to: Route, replace: boolean): unknown {
  if (to.screen !== 'session' || currentRoute().screen !== 'session') return null;
  const opened = openedFrom();
  return { from: routeHash(opened.from), back: replace && opened.back };
}

const position = (state: unknown): number | null =>
  typeof state === 'object' && state !== null && 'at' in state && typeof state.at === 'number'
    ? state.at
    : null;

const stamped = (state: unknown, at: number) => ({ ...(typeof state === 'object' && state), at });

const shownLocation = () => ({
  hash: window.location.hash,
  at: position(window.history.state) ?? 0,
});

export interface Router {
  route: Route;
  go: (to: Route, replace?: boolean) => void;
  open: (to: Route, from: Route) => void;
  back: () => void;
}

export function useRoute(): Router {
  const [hash, setHash] = useState(() => window.location.hash);
  const shown = useRef(shownLocation());
  const leaving = useRef(false);
  useEffect(() => {
    window.history.replaceState(stamped(window.history.state, shown.current.at), '');
    let undoingFrom: number | null = null;
    const reapplyOnLeave = async (viewChange: boolean, at: number) => {
      if (!(await (viewChange ? askViewChange() : askLeave()))) return;
      leaving.current = true;
      window.history.go(at - shown.current.at);
    };
    const read = () => {
      if (window.location.hash === shown.current.hash) {
        undoingFrom = null;
        shown.current = {
          ...shown.current,
          at: position(window.history.state) ?? shown.current.at,
        };
        return;
      }
      const at = position(window.history.state) ?? shown.current.at + 1;
      if (undoingFrom === at) return;
      window.history.replaceState(stamped(window.history.state, at), '');
      const viewChange = isViewChange(shown.current.hash);
      const asks = !questionOpen();
      if (!leaving.current && (!asks || holdsText(viewChange))) {
        undoingFrom = at;
        window.history.go(shown.current.at - at);
        if (asks) void reapplyOnLeave(viewChange, at);
        return;
      }
      leaving.current = false;
      shown.current = { hash: window.location.hash, at };
      setHash(shown.current.hash);
    };
    window.addEventListener('popstate', read);
    window.addEventListener('hashchange', read);
    return () => {
      window.removeEventListener('popstate', read);
      window.removeEventListener('hashchange', read);
    };
  }, []);
  const write = useCallback((to: Route, replace: boolean, state: unknown) => {
    const next = routeHash(to);
    if (next === window.location.hash) return;
    const at = replace ? shown.current.at : shown.current.at + 1;
    if (replace) window.history.replaceState(stamped(state, at), '', next);
    else window.history.pushState(stamped(state, at), '', next);
    shown.current = { hash: next, at };
    setHash(next);
  }, []);
  const go = useCallback(
    (to: Route, replace = false) => write(to, replace, carriedState(to, replace)),
    [write],
  );
  const open = useCallback(
    (to: Route, from: Route) => write(to, false, { from: routeHash(from), back: true }),
    [write],
  );
  const back = useCallback(() => {
    leaving.current = true;
    window.history.back();
  }, []);
  const route = useMemo(() => parseRoute(hash), [hash]);
  useEffect(() => {
    if (hash !== '' && route.screen === 'home') write(route, true, window.history.state);
  }, [route, hash, write]);
  return { route, go, open, back };
}
