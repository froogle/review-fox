import { type JSX, useEffect, useEffectEvent, useRef, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { FOX_DIG } from '../../shared/foxSprites';
import { getJson, postJson, type Session } from '../api';
import { ErrorState } from '../ui/ErrorState';
import { Fox } from '../ui/Fox';
import { Spinner } from '../ui/Spinner';
import { Step } from '../ui/Step';

const POLL_MS = 300;

export interface SessionCreation {
  session: Session | null;
  error: string | null;
  busy: boolean;
  start: (repo: string, pr: number | string) => Promise<void>;
  startLocal: (repo: string, base: string) => Promise<void>;
  retry: () => void; // the last start, again
}

// Starts a session (POST /api/sessions, or /api/local-sessions for local changes) and polls it
// while the server creates the workspace. Calls onOpen once the session is open. The start
// functions never reject: a failure is in `error`.
export function useSessionCreation(onOpen: (s: Session) => void): SessionCreation {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const last = useRef<{ url: string; body: object } | null>(null);
  const onOpened = useEffectEvent(onOpen);

  async function post(url: string, body: object) {
    last.current = { url, body };
    setPosting(true);
    setError(null);
    setSession(null);
    try {
      setSession(await postJson<Session>(url, body));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPosting(false);
    }
  }

  useEffect(() => {
    if (session?.status === 'open') onOpened(session);
    if (session?.status !== 'creating') return;
    const timer = setTimeout(() => {
      getJson<Session>(`/api/sessions/${session.id}`).then(setSession, (e: unknown) =>
        setError(errorMessage(e)),
      );
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [session]);

  return {
    session,
    error,
    busy: posting || session?.status === 'creating',
    start: (repo: string, pr: number | string) => post('/api/sessions', { repo, pr }),
    startLocal: (repo: string, base: string) => post('/api/local-sessions', { repo, base }),
    retry: () => {
      if (last.current) void post(last.current.url, last.current.body);
    },
  };
}

// Step list while creating, plus the failed step's error and Retry.
export function CreationProgress({ creation }: { creation: SessionCreation }): JSX.Element {
  const { session, error, busy } = creation;
  const failedStep = session?.steps.find((s) => s.status === 'failed');
  const failure = session?.status === 'failed' ? session.error : error;
  return (
    <>
      {busy && <Fox sprite={FOX_DIG} />}
      {busy && !session && (
        <p>
          <Spinner /> Starting…
        </p>
      )}
      {session && session.status !== 'open' && (
        <ol className="steps" aria-label="Creating workspace">
          {session.steps.map((s) => (
            <Step key={s.label} step={s} />
          ))}
        </ol>
      )}
      {failure !== null && !busy && (
        <ErrorState
          title={failedStep ? `Failed at “${failedStep.label}”` : 'Could not start the session'}
          error={failure}
          onRetry={session ? creation.retry : undefined}
        />
      )}
    </>
  );
}
