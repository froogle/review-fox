import { useEffect, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { getJson } from '../api';

export interface JsonLoad<T> {
  data: T | null;
  error: string | null;
  reload: () => void;
}

// Loads `url` from our API. A new URL or a reload clears what was there first, and an answer that
// comes after that is ignored.
export function useJson<T>(url: string): JsonLoad<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setData(null);
    setError(null);
    getJson<T>(url).then(
      (d) => current && setData(d),
      (e: unknown) => current && setError(errorMessage(e)),
    );
    return () => {
      current = false;
    };
  }, [url, attempt]);

  return { data, error, reload: () => setAttempt((n) => n + 1) };
}
