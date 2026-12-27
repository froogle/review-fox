import { type JSX, useEffect, useRef } from 'react';

import { FOX_PEEK } from '../../shared/foxSprites';
import type { StoredEntry, TranscriptEntry } from '../api';
import { Fox } from '../ui/Fox';
import { Spinner } from '../ui/Spinner';
import { useJson } from '../ui/useJson';

export function AgentTranscript({
  sessionId,
  runId,
  live,
  reopened,
  finished,
}: {
  sessionId: number;
  runId: number;
  live: StoredEntry[];
  reopened: number;
  finished: boolean;
}): JSX.Element {
  const {
    data: stored,
    error,
    reload,
  } = useJson<StoredEntry[]>(`/api/sessions/${sessionId}/runs/${runId}/transcript`);
  const loadedAt = useRef(reopened);
  useEffect(() => {
    if (loadedAt.current === reopened) return;
    loadedAt.current = reopened;
    reload();
  }, [reopened, reload]);

  const bySeq = new Map<number, TranscriptEntry>();
  for (const e of [...(stored ?? []), ...live]) bySeq.set(e.seq, e.entry);
  const entries = [...bySeq].toSorted(([a], [b]) => a - b);

  // A run that ended before the agent said anything (failed to start, skipped for lack of rules).
  if (finished && stored && entries.length === 0)
    return <p className="faint">No transcript stored for this run.</p>;

  return (
    <details>
      <summary>Transcript ({entries.length})</summary>
      {error !== null && <p role="alert">Could not load the transcript: {error}</p>}
      {!stored && error === null && (
        <p className="row">
          <Spinner /> Loading transcript
        </p>
      )}
      {entries.length === 0 && stored && (
        <p className="empty-state">
          <Fox sprite={FOX_PEEK} />
          <strong>No transcript yet</strong>
          Entries appear here while the agent works.
        </p>
      )}
      {entries.length > 0 && (
        <ul aria-label="Transcript" className="rows transcript stack">
          {entries.map(([seq, entry]) => (
            <Entry key={seq} entry={entry} />
          ))}
        </ul>
      )}
    </details>
  );
}

const MAX_RESULT = 600;

function Entry({ entry: e }: { entry: TranscriptEntry }) {
  switch (e.kind) {
    case 'text': {
      return <li className="transcript-text">{e.text}</li>;
    }
    case 'tool_use': {
      return (
        <li>
          <strong>{e.name}</strong> <code>{describeInput(e.input)}</code>
        </li>
      );
    }
    case 'tool_result': {
      return (
        <li className={e.isError ? 'accent-left status-error' : 'muted'}>
          {e.isError && <strong>Tool error </strong>}
          <pre>
            {e.content.length > MAX_RESULT ? `${e.content.slice(0, MAX_RESULT)}…` : e.content}
          </pre>
        </li>
      );
    }
    case 'denied': {
      return (
        <li className="accent-left status-blocker">
          <strong>Denied {e.toolName}:</strong> {e.message}
        </li>
      );
    }
    case 'retried': {
      return <li className="muted">Retried after: {e.reason}</li>;
    }
  }
}

// The interesting argument of the read-only tools, instead of raw JSON.
function describeInput(input: unknown): string {
  if (input === null || input === undefined) return '';
  if (typeof input !== 'object') return typeof input === 'string' ? input : JSON.stringify(input);
  const fields = new Map<string, unknown>(Object.entries(input));
  const parts = ['command', 'pattern', 'file_path', 'path', 'glob']
    .map((k) => fields.get(k))
    .filter((v) => typeof v === 'string');
  return parts.length > 0 ? parts.join(' ') : JSON.stringify(input);
}
