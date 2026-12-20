import { type JSX, lazy, Suspense, useMemo, useState } from 'react';

import { mapAroundFile, nodeFindings } from '../../shared/nodeFindings';
import {
  type Diagram,
  type DiagramLayout,
  type Draft,
  postJson,
  type SessionDiagram,
} from '../api';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';
import { ExpansionStatus } from './diagramExpansion';
import { couldNotLoad, type MapState, mapState, useSessionMap } from './sessionMap';

const DiagramCanvas = lazy(() =>
  import('./DiagramCanvas').then((m) => ({ default: m.DiagramCanvas })),
);

// A draft's diagram is laid out afresh: the map's saved layout is for the whole map.
const EMPTY_LAYOUT: DiagramLayout = { positions: {}, layers: {}, groups: {} };

// Under a draft (#81): the boxes of the Cartographer's map whose files include the draft's file,
// and their direct neighbours, cut from the stored map in the browser (ADR 0008): no agent runs
// and nothing is stored. Drags stay in this view. A file on no box offers Expand, which pulls its
// box into the session's map (the full map's too). `drafts`: as the full map, to leave out findings the user
// discarded or that were suppressed.
export function DraftDiagram({ draft, drafts }: { draft: Draft; drafts: Draft[] }): JSX.Element {
  const { sessionId, file } = draft;
  const map = useSessionMap();
  const { runs, diagram, showGraph, expansion } = map;
  const cut = useMemo(() => diagram?.graph && mapAroundFile(diagram.graph, file), [diagram, file]);
  const findings = useMemo(() => nodeFindings(cut?.nodes ?? [], runs, drafts), [cut, runs, drafts]);
  const [layout, setLayout] = useState(EMPTY_LAYOUT);
  const [height, setHeight] = useState<number | null>(null);

  let body = cut ? null : waiting(mapState(map));
  if (cut?.nodes.length === 0)
    body = <NoBox sessionId={sessionId} file={file} onGraph={showGraph} />;
  return (
    <section
      aria-label={`Map around ${file}`}
      className="diagram draft-diagram"
      style={height === null ? undefined : { ['--map-h' as string]: `${height}px` }}
    >
      {body ??
        (cut && (
          <Suspense fallback={<Loading />}>
            <DiagramCanvas
              graph={cut}
              layout={layout}
              onLayoutChange={setLayout}
              refitKey={0}
              findings={findings}
              openNodeId={null}
              onOpen={undefined}
              onExpand={expansion.start}
              onChat={undefined}
              chatNodeIds={undefined}
              expandingId={expansion.pending?.node.id ?? null}
              onFitHeight={setHeight}
            />
            <ExpansionStatus expansion={expansion} />
          </Suspense>
        ))}
    </section>
  );
}

const Loading = () => (
  <p role="status" className="diagram-message">
    <Spinner /> Loading the map…
  </p>
);

// Why there is no map to cut yet. A map already loaded stays shown while the Cartographer
// re-runs.
function waiting(state: MapState): JSX.Element {
  switch (state.kind) {
    case 'no-run': {
      return (
        <p className="diagram-message">
          No map yet: the Cartographer hasn’t run in this session. Re-run everything in the Agents
          sidebar to build one.
        </p>
      );
    }
    case 'run-failed': {
      return (
        <p role="alert" className="diagram-message">
          Cartographer failed: {state.error}. Retry from its card in the Agents sidebar.
        </p>
      );
    }
    case 'building': {
      return (
        <p role="status" className="diagram-message">
          <Spinner /> The map is being built. It shows here when the Cartographer finishes.
        </p>
      );
    }
    case 'load-failed': {
      return (
        <p role="alert" className="diagram-message">
          {couldNotLoad('map', state.error)}
        </p>
      );
    }
    case 'missing': {
      return (
        <p className="diagram-message">
          No map yet. Generate one with Regenerate map in the Diagram view.
        </p>
      );
    }
    case 'connecting':
    case 'loading':
    case 'loaded': {
      return <Loading />;
    }
  }
}

// The draft's file is on no box: Expand asks for its box and neighbours (the cached base map,
// else a small agent run), and the map comes back with it.
function NoBox({
  sessionId,
  file,
  onGraph,
}: {
  sessionId: number;
  file: string;
  onGraph: (graph: Diagram) => void;
}): JSX.Element {
  const { pending, error, run } = useAction(async () => {
    const d = await postJson<SessionDiagram>(`/api/sessions/${sessionId}/diagram/expand`, {
      file,
    });
    onGraph(d.graph);
  });
  return (
    <div className="diagram-note">
      <span>
        <span className="mono">{file.split('/').at(-1)}</span> isn’t on the map yet.
      </span>
      <button
        type="button"
        disabled={pending}
        title={`Add the part of the code that holds ${file}, and what it links to`}
        onClick={() => void run()}
      >
        {pending && <Spinner />} Add it to the map
      </button>
      {error !== null && <p role="alert">Could not add it: {error}</p>}
    </div>
  );
}
