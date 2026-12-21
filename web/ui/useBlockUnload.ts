import { useEffect } from 'react';

const blockers = new Set<symbol>();
const sessionBlockers = new Set<symbol>();

const ask = () => window.confirm('Leave this screen? Text you have not saved will be lost.');

export const confirmLeave = (): boolean =>
  (blockers.size === 0 && sessionBlockers.size === 0) || ask();

export const confirmViewChange = (): boolean => blockers.size === 0 || ask();

export function useBlockUnload(
  blocked: boolean,
  { survivesViewChange = false }: { survivesViewChange?: boolean } = {},
): void {
  useEffect(() => {
    if (!blocked) return;
    const block = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    const set = survivesViewChange ? sessionBlockers : blockers;
    const blocker = Symbol('blocker');
    set.add(blocker);
    window.addEventListener('beforeunload', block);
    return () => {
      set.delete(blocker);
      window.removeEventListener('beforeunload', block);
    };
  }, [blocked, survivesViewChange]);
}
