import {
  createContext,
  type Dispatch,
  type JSX,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

import { errorMessage } from '../../shared/errors';
import {
  type AgentRun,
  ApiError,
  type Diagram,
  type DiagramLayout,
  getJson,
  type SessionDiagram,
} from '../api';
import { useSessionEvents } from '../sessionState/sessionEvents';
import { type Expansion, useExpansion } from './diagramExpansion';

// undefined = not connected yet; null = the Cartographer hasn't run in this session.
export type CartographerRun = AgentRun | null | undefined;
export interface StoredDiagram {
  graph?: Diagram;
  layout?: DiagramLayout; // the user's saved layout, as loaded with the graph
  stale?: boolean;
  missing?: boolean; // the run finished but left no map to draw (e.g. one saved before layers)
  error?: string;
}

// The session's map as the Cartographer's run gives it, followed over the SSE stream, and
// expanding its nodes (which updates it). One per session screen, shared by the full map and a
// draft's diagram (#81), so a box pulled in under a draft is on the full map too.
// `run`: undefined = not connected yet; null = the Cartographer hasn't run in this session.
export interface SessionMap {
  runs: AgentRun[];
  run: CartographerRun;
  diagram: StoredDiagram | null;
  showGraph: (graph: Diagram) => void; // shows a map the server changed (an expansion)
  expansion: Expansion;
}

const SharedMap = createContext<{ map: SessionMap; want: () => void } | null>(null);

// Holds the session's map. It is loaded only once a view asks for it (useSessionMap), so a
// session that never shows a diagram never fetches one.
export function SessionMapProvider({
  sessionId,
  children,
}: {
  sessionId: number;
  children: ReactNode;
}): JSX.Element {
  const [wanted, setWanted] = useState(false);
  const want = useCallback(() => setWanted(true), []);
  const { runs: latest } = useSessionEvents();
  const runs = useMemo(() => latest ?? [], [latest]);
  const run: CartographerRun =
    latest === null ? undefined : (runs.find((r) => r.agentKey === 'cartographer') ?? null);
  const [diagram, setDiagram] = useStoredDiagram(
    sessionId,
    wanted && run?.status === 'done' ? run.id : null,
  );
  const showGraph = useCallback(
    (graph: Diagram) => setDiagram((d) => (d?.graph ? { ...d, graph } : d)),
    [setDiagram],
  );
  const expansion = useExpansion(sessionId, showGraph);
  const value = useMemo(
    () => ({ map: { runs, run, diagram, showGraph, expansion }, want }),
    [runs, run, diagram, showGraph, expansion, want],
  );
  return <SharedMap.Provider value={value}>{children}</SharedMap.Provider>;
}

// The session's map (SessionMapProvider), loading it if it isn't yet.
export function useSessionMap(): SessionMap {
  const shared = useContext(SharedMap);
  if (!shared) throw new Error('useSessionMap needs a SessionMapProvider');
  const { map, want } = shared;
  useEffect(want, [want]);
  return map;
}

// The stored diagram of the Cartographer's finished run (`doneRunId`), loaded again for each new
// run.
function useStoredDiagram(
  sessionId: number,
  doneRunId: number | null,
): [StoredDiagram | null, Dispatch<SetStateAction<StoredDiagram | null>>] {
  const [diagram, setDiagram] = useState<StoredDiagram | null>(null);
  useEffect(() => {
    if (doneRunId === null) return;
    let current = true;
    setDiagram({});
    getJson<SessionDiagram>(`/api/sessions/${sessionId}/diagram`).then(
      (d) => {
        if (current) setDiagram({ graph: d.graph, layout: d.layout, stale: d.stale });
      },
      (e: unknown) => {
        if (!current) return;
        setDiagram(
          e instanceof ApiError && e.status === 404
            ? { missing: true }
            : { error: errorMessage(e) },
        );
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, doneRunId]);
  return [diagram, setDiagram];
}

// Where the map is, for the views to say: the stream not connected yet, no Cartographer run, its
// run failed or still going, the map failing to load, missing or loading, or the map itself.
export type MapState =
  | { kind: 'connecting' }
  | { kind: 'no-run' }
  | { kind: 'run-failed'; error: string | null }
  | { kind: 'building'; run: AgentRun }
  | { kind: 'load-failed'; error: string }
  | { kind: 'missing' }
  | { kind: 'loading' }
  | { kind: 'loaded'; graph: Diagram };

export function mapState({ run, diagram }: Pick<SessionMap, 'run' | 'diagram'>): MapState {
  if (run === undefined) return { kind: 'connecting' };
  if (run === null) return { kind: 'no-run' };
  if (run.status === 'error') return { kind: 'run-failed', error: run.error };
  if (run.status !== 'done') return { kind: 'building', run };
  if (diagram?.error !== undefined) return { kind: 'load-failed', error: diagram.error };
  if (diagram?.missing === true) return { kind: 'missing' };
  if (!diagram?.graph) return { kind: 'loading' };
  return { kind: 'loaded', graph: diagram.graph };
}

// "Could not load the map (why)."; with no reason, no brackets.
export const couldNotLoad = (what: string, error: string): string =>
  error === '' ? `Could not load the ${what}.` : `Could not load the ${what} (${error}).`;
