import {
  createContext,
  type JSX,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import { type AgentRun, parseApiJson, type SessionEvent, type StoredEntry } from '../api';

export interface SessionEvents {
  closed: boolean;
  runs: AgentRun[] | null;
  live: Record<number, StoredEntry[]>;
  reopened: number;
  onRun: (fn: (run: AgentRun) => void) => () => void;
}

const Shared = createContext<SessionEvents | null>(null);

export function SessionEventsProvider({
  sessionId,
  children,
}: {
  sessionId: number;
  children: ReactNode;
}): JSX.Element {
  return <Shared.Provider value={useStream(sessionId)}>{children}</Shared.Provider>;
}

export function useSessionEvents(): SessionEvents {
  const shared = useContext(Shared);
  if (!shared) throw new Error('useSessionEvents needs a SessionEventsProvider');
  return shared;
}

// A run that has not ended: queued or working.
export const isActive = (run: AgentRun): boolean =>
  run.status === 'queued' || run.status === 'working';

// Live from the stream: true while any agent's latest run is queued or working; false until the
// snapshot arrives. Post review and the Follow-ups tab's threads (#2) wait for it.
export function useAgentsRunning(): boolean {
  const { runs } = useSessionEvents();
  return (runs ?? []).some(isActive);
}

function useStream(sessionId: number): SessionEvents {
  const [runs, setRuns] = useState<AgentRun[] | null>(null);
  const [live, setLive] = useState<Record<number, StoredEntry[]>>({});
  const [closed, setClosed] = useState(false);
  const [reopened, setReopened] = useState(0);
  const listeners = useRef(new Set<(run: AgentRun) => void>());
  const known = useRef<AgentRun[] | null>(null);
  const [onRun] = useState(() => (fn: (run: AgentRun) => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  });

  const [opened, setOpened] = useState(0);
  useEffect(() => {
    const es = new EventSource(`/api/sessions/${sessionId}/events`);
    let reopen: ReturnType<typeof setTimeout> | undefined;
    es.addEventListener('error', () => {
      if (es.readyState === EventSource.CLOSED)
        reopen = setTimeout(() => setOpened((n) => n + 1), 500);
    });
    es.addEventListener('runs', (e: MessageEvent<string>) => {
      const snapshot = parseApiJson<AgentRun[]>(e.data);
      const before = known.current;
      known.current = snapshot;
      setRuns(snapshot);
      if (before === null) return;
      setReopened((n) => n + 1);
      for (const run of snapshot)
        if (before.every((r) => r.id !== run.id || r.status !== run.status))
          for (const fn of listeners.current) fn(run);
    });
    es.addEventListener('run', (e: MessageEvent<string>) => {
      const run = parseApiJson<AgentRun>(e.data);
      known.current = upsert(known.current ?? [], run);
      setRuns(known.current);
      for (const fn of listeners.current) fn(run);
    });
    es.addEventListener('transcript', (e: MessageEvent<string>) => {
      const { runId, seq, entry } = parseApiJson<
        Extract<SessionEvent, { event: 'transcript' }>['data']
      >(e.data);
      setLive((prev) => ({ ...prev, [runId]: [...(prev[runId] ?? []), { seq, entry }] }));
    });
    es.addEventListener('closed', () => setClosed(true));
    return () => {
      clearTimeout(reopen);
      es.close();
    };
  }, [sessionId, opened]);

  return { runs, live, reopened, onRun, closed };
}

function upsert(runs: AgentRun[], run: AgentRun): AgentRun[] {
  const existing = runs.find((r) => r.agentKey === run.agentKey);
  if (!existing) return [...runs, run];
  if (existing.id > run.id) return runs;
  return runs.map((r) => (r === existing ? run : r));
}
