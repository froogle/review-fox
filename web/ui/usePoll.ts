import { useEffect, useEffectEvent, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { getJson } from '../api';

export const POLL_MS = 300;

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- T types the server's JSON for onData, as getJson does
export function usePoll<T>(url: string | null, onData: (d: T) => void): string | null {
  const [error, setError] = useState<string | null>(null);
  const [polls, setPolls] = useState(0);
  const deliver = useEffectEvent(onData);

  useEffect(() => {
    if (url === null) return;
    let current = true;
    const timer = setTimeout(() => {
      getJson<T>(url).then(
        (d) => {
          if (!current) return;
          setError(null);
          deliver(d);
          setPolls((n) => n + 1);
        },
        (e: unknown) => {
          if (!current) return;
          setError(errorMessage(e));
          setPolls((n) => n + 1);
        },
      );
    }, POLL_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [url, polls]);

  return error;
}
