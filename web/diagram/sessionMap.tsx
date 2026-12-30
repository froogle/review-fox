import {
  createContext,
  type Dispatch,
  type JSX,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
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
  postJson,
  type SessionDiagram,
} from '../api';
import { isActive, useSessionEvents } from '../sessionState/sessionEvents';
import { useAction } from '../ui/useAction';
import { type Expansion, useExpansion } from './diagramExpansion';

export type CartographerRun = AgentRun | null | undefined;
export interface StoredDiagram {
  graph?: Diagram;
  layout?: DiagramLayout;
  stale?: boolean;
  grewByItself?: boolean;
  missing?: boolean;
  error?: string;
}

export interface SessionMap {
  runs: AgentRun[];
  run: CartographerRun;
  diagram: StoredDiagram | null;
  showGraph: (graph: Diagram) => void;
  expansion: Expansion;
  startError: string | null;
  startMap: () => Promise<void>;
}

const SharedMap = createContext<{ map: SessionMap; want: () => void } | null>(null);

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
  const [diagram, setDiagram] = useStoredDiagram(sessionId, wanted ? savedMapKey(run) : null);
  const showGraph = useCallback(
    (graph: Diagram) => setDiagram((d) => (d?.graph ? { ...d, graph, grewByItself: false } : d)),
    [setDiagram],
  );
  const expansion = useExpansion(sessionId, showGraph);
  const { error: startError, run: startMap } = useAction(() => startCartographer(sessionId));
  const startMissingMap = useEffectEvent(() => void startMap());
  const mapIsMissing = wanted && run === null;
  useEffect(() => {
    if (mapIsMissing) startMissingMap();
  }, [mapIsMissing]);
  const value = useMemo(
    () => ({ map: { runs, run, diagram, showGraph, expansion, startError, startMap }, want }),
    [runs, run, diagram, showGraph, expansion, startError, startMap, want],
  );
  return <SharedMap.Provider value={value}>{children}</SharedMap.Provider>;
}

export function useSessionMap(): SessionMap {
  const shared = useContext(SharedMap);
  if (!shared) throw new Error('useSessionMap needs a SessionMapProvider');
  const { map, want } = shared;
  useEffect(want, [want]);
  return map;
}

async function startCartographer(sessionId: number): Promise<void> {
  try {
    await postJson(`/api/sessions/${sessionId}/agents/cartographer/run`);
  } catch (e) {
    const alreadyRunning = e instanceof ApiError && e.status === 409;
    if (!alreadyRunning) throw e;
  }
}

function savedMapKey(run: CartographerRun): string | null {
  if (!run) return null;
  if (!isActive(run)) return `${run.id} ended`;
  const mapIsSaved = run.step === 'slice' || run.step === 'base-map-update';
  return mapIsSaved ? `${run.id} ${run.step}` : null;
}

export const isStillDrawing = (run: AgentRun): boolean =>
  isActive(run) && run.step !== 'base-map-update';

function useStoredDiagram(
  sessionId: number,
  mapKey: string | null,
): [StoredDiagram | null, Dispatch<SetStateAction<StoredDiagram | null>>] {
  const [diagram, setDiagram] = useState<StoredDiagram | null>(null);
  useEffect(() => {
    if (mapKey === null) return;
    let current = true;
    getJson<SessionDiagram>(`/api/sessions/${sessionId}/diagram`).then(
      (d) => {
        if (current) setDiagram((shown) => withLoaded(shown, d));
      },
      (e: unknown) => {
        if (!current) return;
        const isMissing = e instanceof ApiError && e.status === 404;
        setDiagram((shown) =>
          isMissing ? { missing: true } : { ...shown, error: errorMessage(e) },
        );
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, mapKey]);
  return [diagram, setDiagram];
}

function withLoaded(shown: StoredDiagram | null, loaded: SessionDiagram): StoredDiagram {
  const { graph, layout, stale } = loaded;
  if (!shown?.graph) return { graph, layout, stale };
  const isSameMap = JSON.stringify(shown.graph) === JSON.stringify(graph);
  return {
    graph: isSameMap ? shown.graph : graph,
    layout: shown.layout ?? layout,
    stale,
    grewByItself: true,
  };
}

export type MapState =
  | { kind: 'connecting' }
  | { kind: 'no-run'; error: string | null }
  | { kind: 'run-failed'; error: string | null }
  | { kind: 'building'; run: AgentRun }
  | { kind: 'load-failed'; error: string }
  | { kind: 'missing' }
  | { kind: 'loading' }
  | { kind: 'loaded'; graph: Diagram };

export function mapState({
  run,
  diagram,
  startError,
}: Pick<SessionMap, 'run' | 'diagram' | 'startError'>): MapState {
  if (run === undefined) return { kind: 'connecting' };
  if (run === null) return { kind: 'no-run', error: startError };
  const graph = diagram?.graph;
  const hasBoxes = graph !== undefined && graph.nodes.length > 0;
  if (hasBoxes && run.step !== 'base-map') return { kind: 'loaded', graph };
  if (run.status === 'error') return { kind: 'run-failed', error: run.error };
  if (isStillDrawing(run)) return { kind: 'building', run };
  if (diagram?.error !== undefined) return { kind: 'load-failed', error: diagram.error };
  if (diagram?.missing === true) return { kind: 'missing' };
  if (!graph) return { kind: 'loading' };
  return { kind: 'loaded', graph };
}

export const couldNotLoad = (what: string, error: string): string =>
  error === '' ? `Could not load the ${what}.` : `Could not load the ${what} (${error}).`;
