import { useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { del, getJson, postJson, type Session } from '../api';

const POLL_MS = 300;

export interface Rebase {
  busy: boolean;
  error: string | null;
  start: () => Promise<void>; // never rejects: a failure is in `error`
  dismiss: () => Promise<void>;
}

// Rebasing the session onto the PR's new head (spec §11), or for a local session Refresh
// snapshot (#32: same steps after a new snapshot of the working tree). Started only by the user;
// polls the session while the server works through the steps, passing each update to onSession.
export function useRebase(session: Session, onSession: (s: Session) => void): Rebase {
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSessionRef = useRef(onSession);
  onSessionRef.current = onSession;
  const running = session.rebase?.status === 'running';

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => {
      getJson<Session>(`/api/sessions/${session.id}`).then(onSessionRef.current, (e: unknown) =>
        setError(errorMessage(e)),
      );
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [session, running]);

  return {
    busy: posting || running,
    error,
    async start() {
      setPosting(true);
      setError(null);
      try {
        const action = session.kind === 'local' ? 'refresh-snapshot' : 'rebase';
        onSessionRef.current(await postJson<Session>(`/api/sessions/${session.id}/${action}`));
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setPosting(false);
      }
    },
    async dismiss() {
      await del(`/api/sessions/${session.id}/rebase`).catch(() => {
        // Only hides the outcome: hide it here even if the server missed it (it shows again on reload).
      });
      onSessionRef.current({ ...session, rebase: null });
    },
  };
}
