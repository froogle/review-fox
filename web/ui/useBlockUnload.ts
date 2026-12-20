import { useEffect } from 'react';

export function useBlockUnload(blocked: boolean): void {
  useEffect(() => {
    if (!blocked) return;
    const block = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', block);
    return () => window.removeEventListener('beforeunload', block);
  }, [blocked]);
}
