import { type JSX, useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { ApiError, type Draft, postJson, type Session } from '../api';
import { sessionTitle } from '../sessionState/sessionWords';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';
import { useJson } from '../ui/useJson';
import { CreationProgress, useSessionCreation } from './SessionCreation';

export function RecreateWorkspace({
  session,
  onSession,
  onLeave,
}: {
  session: Session;
  onSession: (s: Session) => void;
  onLeave: () => void;
}): JSX.Element {
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const [blocked, setBlocked] = useState<'headGone' | 'closed' | null>(null);
  const rebuild = useAction(async () => {
    try {
      const rebuilt = await postJson<Session>(`/api/sessions/${session.id}/worktree`);
      if (shown.current) onSession(rebuilt);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 409) setBlocked('headGone');
      else if (e.status === 404) setBlocked('closed');
      else throw e;
    }
  });

  const creation = useSessionCreation(onSession);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  async function startOver() {
    setClosing(true);
    setCloseError(null);
    try {
      await postJson<Session>(`/api/sessions/${session.id}/close`);
    } catch (e) {
      setCloseError(errorMessage(e));
      return;
    } finally {
      setClosing(false);
    }
    if (session.kind === 'local') await creation.startLocal(session.repo, session.baseRef ?? '');
    else await creation.start(session.repo, session.prNumber);
  }

  const started = creation.session !== null || creation.busy || creation.error !== null;
  return (
    <main>
      <button
        className="btn-subtle"
        onClick={onLeave}
        title={
          started || closing
            ? undefined
            : 'Leave this session open without rebuilding its workspace'
        }
      >
        ← Back
      </button>
      <h1>{sessionTitle(session)}</h1>
      {blocked === null && (
        <div role="alert" className="error-state">
          The workspace for this session is missing or broken:{' '}
          <span className="mono">{session.worktreePath}</span>
          <p>Rebuilding it keeps this review: its drafts, agent results and map are kept.</p>
          {rebuild.error !== null && <pre>{rebuild.error}</pre>}
          <p>
            <button onClick={() => void rebuild.run()} disabled={rebuild.pending}>
              {rebuild.pending && <Spinner />}
              Rebuild workspace
            </button>
          </p>
        </div>
      )}
      {blocked === 'closed' && (
        <div role="alert" className="error-state">
          Session {session.id} was closed.
        </div>
      )}
      {blocked === 'headGone' && !started && (
        <StartOverNotice
          session={session}
          closing={closing}
          closeError={closeError}
          onStartOver={() => void startOver()}
        />
      )}
      <CreationProgress creation={creation} />
    </main>
  );
}

function StartOverNotice({
  session,
  closing,
  closeError,
  onStartOver,
}: {
  session: Session;
  closing: boolean;
  closeError: string | null;
  onStartOver: () => void;
}): JSX.Element {
  const drafts = useJson<Draft[]>(`/api/sessions/${session.id}/drafts`);
  const lost = unpostedWords(drafts.data?.filter(isUnposted).length);
  return (
    <div role="alert" className="error-state">
      <p>
        This review&apos;s head commit is no longer in the repo, so its workspace can&apos;t be
        rebuilt. Starting over closes this session: its {lost}agent results and its map{' '}
        {session.kind === 'local'
          ? 'are lost.'
          : 'are not carried over. Posted and discarded drafts still count in the new review.'}
      </p>
      {closeError !== null && <pre>{closeError}</pre>}
      <p>
        <button onClick={onStartOver} disabled={closing}>
          {closing && <Spinner />}
          Start over
        </button>
      </p>
    </div>
  );
}

const isUnposted = (d: Draft) =>
  d.followUp === null && (d.state === 'suggested' || d.state === 'accepted');

function unpostedWords(count: number | undefined): string {
  if (count === undefined) return 'unposted drafts, its ';
  if (count === 0) return '';
  return count === 1 ? '1 unposted draft, its ' : `${count} unposted drafts, its `;
}
