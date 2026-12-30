import { type JSX, useCallback, useMemo } from 'react';

import { nodeFindings } from '../../shared/nodeFindings';
import {
  type CallSite,
  type Diagram,
  type DiagramNode,
  type Draft,
  type Finding,
  postJson,
  type SessionDiagram,
} from '../api';
import { useReviewFocus } from '../sessionState/reviewFocus';
import { isActive } from '../sessionState/sessionEvents';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';
import { ExpansionStatus } from './diagramExpansion';
import { FileMap, LoadingMap, MapSection } from './FileMap';
import { couldNotLoad, type MapState, mapState, useSessionMap } from './sessionMap';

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
  const { runs, run, diagram, showGraph, expansion } = map;
  const graph = diagram?.graph;
  const findings = useMemo(
    () => nodeFindings(graph?.nodes ?? [], runs, drafts),
    [graph, runs, drafts],
  );
  const { jumpTo, canJump } = useReviewFocus();
  const openSite = useCallback((site: CallSite) => jumpTo(site.file, site.line), [jumpTo]);
  const openFinding = useCallback(
    (f: Finding) => jumpTo(f.file, f.line, { findingId: f.id }),
    [jumpTo],
  );

  if (!graph) return <MapSection file={file}>{waiting(mapState(map), map.startMap)}</MapSection>;
  return (
    <FileMap
      graph={graph}
      file={file}
      findings={findings}
      onOpenNode={onOpen}
      onOpenSite={openSite}
      onOpenFinding={openFinding}
      canOpen={canJump}
      onExpand={expansion.start}
      expandingId={expansion.pending?.node.id ?? null}
      note={
        run && isActive(run) ? (
          <BeingPlaced file={file} />
        ) : (
          <NoBox sessionId={sessionId} file={file} onGraph={showGraph} />
        )
      }
    >
      <ExpansionStatus expansion={expansion} />
    </FileMap>
  );
}

function waiting(state: MapState, startMap: () => Promise<void>): JSX.Element {
  switch (state.kind) {
    case 'no-run': {
      if (state.error === null) return <BuildingMap />;
      return (
        <p role="alert" className="diagram-message">
          Could not start the Cartographer: {state.error}{' '}
          <button type="button" onClick={() => void startMap()}>
            Try again
          </button>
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
      return <BuildingMap />;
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
      return <LoadingMap />;
    }
  }
}

function BuildingMap(): JSX.Element {
  return (
    <p role="status" className="diagram-message">
      <Spinner /> The map is being built. It shows here as soon as it is ready.
    </p>
  );
}

function BeingPlaced({ file }: { file: string }): JSX.Element {
  return (
    <p role="status" className="diagram-message">
      <Spinner /> <span className="mono">{file.split('/').at(-1)}</span> is still being placed on
      the map.
    </p>
  );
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
