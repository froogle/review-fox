import { useEffect } from 'react';

const blockers = new Set<symbol>();

export const confirmLeave = (): boolean =>
  blockers.size === 0 || window.confirm('Leave this screen? Text you have not saved will be lost.');

export function useBlockUnload(blocked: boolean): void {
  useEffect(() => {
    if (!blocked) return;
    const block = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    const blocker = Symbol('blocker');
    blockers.add(blocker);
    window.addEventListener('beforeunload', block);
    return () => {
      blockers.delete(blocker);
      window.removeEventListener('beforeunload', block);
    };
  }, [blocked]);
}
