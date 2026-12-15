import { useCallback, useRef } from 'react';

// For requests where only the newest may land. Call what this returns when a request starts: the
// check it gives back says whether nothing newer has started since. What it returns never changes,
// so it is safe in a dependency list.
export function useLatest(): () => () => boolean {
  const newest = useRef(0);
  return useCallback(() => {
    const request = ++newest.current;
    return () => request === newest.current;
  }, []);
}
