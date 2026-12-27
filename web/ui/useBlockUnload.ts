import { useEffect } from 'react';

const blockers = new Set<symbol>();
const sessionBlockers = new Set<symbol>();

const ask = () => window.confirm('Leave this screen? Text you have not saved will be lost.');

export const confirmLeave = (): boolean =>
  (blockers.size === 0 && sessionBlockers.size === 0) || ask();

export const confirmViewChange = (): boolean => blockers.size === 0 || ask();

const question: { asker: (() => Promise<boolean>) | null; asking: Promise<boolean> | null } = {
  asker: null,
  asking: null,
};

export const setLeaveAsker = (asker: (() => Promise<boolean>) | null): void => {
  question.asker = asker;
};

const askInPage = (): Promise<boolean> => {
  if (!question.asker)
    return Promise.reject(new Error('Text is held but no LeaveQuestion is mounted'));
  question.asking ??= question.asker().finally(() => {
    question.asking = null;
  });
  return question.asking;
};

export const questionOpen = (): boolean => question.asking !== null;

export const holdsText = (viewChange: boolean): boolean =>
  blockers.size > 0 || (!viewChange && sessionBlockers.size > 0);

export const askLeave = (): Promise<boolean> =>
  holdsText(false) ? askInPage() : Promise.resolve(true);

export const askViewChange = (): Promise<boolean> =>
  holdsText(true) ? askInPage() : Promise.resolve(true);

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
