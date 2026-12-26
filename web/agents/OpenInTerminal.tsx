import { type ReactNode, useState } from 'react';

import { ApiError, postJson } from '../api';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';

// "Open in terminal" for an agent running in an hc terminal (spec §6.8). Shown only when the
// server runs agents in hc (GET /api/runner). The server opens `hc attach <name>` in the default
// terminal emulator; the command is shown too, to run by hand if no window appears.
export function OpenInTerminal({
  sessionId,
  agentKey,
}: {
  sessionId: number;
  agentKey: string;
}): ReactNode {
  const [command, setCommand] = useState<string | null>(null);
  const { pending, error, run } = useAction(async () => {
    setCommand(null);
    try {
      const data = await postJson<{ command: string }>(
        `/api/sessions/${sessionId}/agents/${agentKey}/terminal`,
      );
      setCommand(data.command);
    } catch (e) {
      // A terminal that failed to open still says how to attach by hand.
      if (e instanceof ApiError && typeof e.data['command'] === 'string') {
        setCommand(e.data['command']);
      }
      throw e;
    }
  });

  return (
    <span className="agent-terminal" onClick={(e) => e.stopPropagation()}>
      <button className="btn-subtle" disabled={pending} onClick={() => void run()}>
        {pending && <Spinner />}
        Open in terminal
      </button>
      {error === null ? (
        command !== null && (
          <span>
            {' '}
            Opened. Or run <code>{command}</code>
          </span>
        )
      ) : (
        <span role="alert">
          {error}
          {command !== null && (
            <>
              {' '}
              Run it yourself: <code>{command}</code>
            </>
          )}
        </span>
      )}
    </span>
  );
}
