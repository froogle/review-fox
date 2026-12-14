import { useState } from 'react';

import { errorMessage } from '../../shared/errors';

export interface Action {
  pending: boolean;
  error: string | null;
  run: () => Promise<void>;
}

// Runs `fn` for a button: `pending` while it runs, `error` if it failed, until the next run. `run`
// never rejects.
export function useAction(fn: () => Promise<unknown>): Action {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setPending(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }

  return { pending, error, run };
}
