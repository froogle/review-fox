import { type JSX, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { postJson, type Session } from '../api';
import { sessionTitle } from '../sessionState/sessionWords';
import { Spinner } from '../ui/Spinner';
import { CreationProgress, useSessionCreation } from './SessionCreation';

// Shown when resuming an open session whose worktree is missing or broken (e.g. the server was
// killed mid `git worktree add`): close it and create the workspace again.
export function RecreateWorkspace({
  session,
  onSession,
  onLeave,
}: {
  session: Session;
  onSession: (s: Session) => void;
  onLeave: () => void;
}): JSX.Element {
  const creation = useSessionCreation(onSession);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  async function recreate() {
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
            : 'Leave this session open without recreating its workspace'
        }
      >
        ← Back
      </button>
      <h1>{sessionTitle(session)}</h1>
      {!started && (
        <div role="alert" className="error-state">
          The workspace for this session is missing or broken:{' '}
          <span className="mono">{session.worktreePath}</span>
          {closeError !== null && <pre>{closeError}</pre>}
          <p>
            <button onClick={() => void recreate()} disabled={closing}>
              {closing && <Spinner />}
              Recreate workspace
            </button>
          </p>
        </div>
      )}
      <CreationProgress creation={creation} />
    </main>
  );
}
