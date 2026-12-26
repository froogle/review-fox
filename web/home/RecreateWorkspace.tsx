import { type JSX, useEffect, useRef } from 'react';

import { postJson, type Session } from '../api';
import { sessionTitle } from '../sessionState/sessionWords';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';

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
  const rebuild = useAction(async () => {
    const rebuilt = await postJson<Session>(`/api/sessions/${session.id}/worktree`);
    if (shown.current) onSession(rebuilt);
  });

  return (
    <main>
      <button
        className="btn-subtle"
        onClick={onLeave}
        title="Leave this session open without rebuilding its workspace"
      >
        ← Back
      </button>
      <h1>{sessionTitle(session)}</h1>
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
    </main>
  );
}
