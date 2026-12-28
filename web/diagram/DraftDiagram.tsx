import { type JSX, lazy, Suspense, useCallback, useMemo, useState } from 'react';

import { mapAroundFile, nodeFindings } from '../../shared/nodeFindings';
import {
  type CallSite,
  type Diagram,
  type DiagramLayout,
  type DiagramNode,
  type Draft,
  type Finding,
  postJson,
  type SessionDiagram,
} from '../api';
import { useReviewFocus } from '../sessionState/reviewFocus';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';
import { ExpansionStatus } from './diagramExpansion';
import { couldNotLoad, type MapState, mapState, useSessionMap } from './sessionMap';

const DiagramCanvas = lazy(() =>
  import('./DiagramCanvas').then((m) => ({ default: m.DiagramCanvas })),
);

const EMPTY_LAYOUT: DiagramLayout = { positions: {}, layers: {}, groups: {} };

export function DraftDiagram({
  draft,
  drafts,
  onOpen,
}: {
  draft: Draft;
  drafts: Draft[];
  onOpen: (node: DiagramNode) => void;
}): JSX.Element {
  const { sessionId, file } = draft;
  const map = useSessionMap();
  const { runs, diagram, showGraph, expansion } = map;
  const cut = useMemo(() => diagram?.graph && mapAroundFile(diagram.graph, file), [diagram, file]);
  const findings = useMemo(() => nodeFindings(cut?.nodes ?? [], runs, drafts), [cut, runs, drafts]);
  const [layout, setLayout] = useState(EMPTY_LAYOUT);
  const [height, setHeight] = useState<number | null>(null);
  const { jumpTo, canJump } = useReviewFocus();
  const openSite = useCallback((site: CallSite) => jumpTo(site.file, site.line), [jumpTo]);
  const openFinding = useCallback(
    (f: Finding) => jumpTo(f.file, f.line, { findingId: f.id }),
    [jumpTo],
  );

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
              onOpen={onOpen}
              onExpand={expansion.start}
              onChat={undefined}
              chatNodeIds={undefined}
              expandingId={expansion.pending?.node.id ?? null}
              onFitHeight={setHeight}
              onOpenSite={openSite}
              onOpenFinding={openFinding}
              canOpen={canJump}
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
