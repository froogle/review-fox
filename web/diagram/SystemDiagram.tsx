import { type JSX, lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo } from 'react';

import { FOX_PEEK } from '../../shared/foxSprites';
import { type NodeFindings, nodeFindings } from '../../shared/nodeFindings';
import type { AgentRun, CallSite, Diagram, DiagramNode, Draft, Finding } from '../api';
import { useReviewFocus } from '../sessionState/reviewFocus';
import { isActive } from '../sessionState/sessionEvents';
import { Fox } from '../ui/Fox';
import { Spinner } from '../ui/Spinner';
import { type Expansion, ExpansionStatus } from './diagramExpansion';
import { DiagramSteps } from './DiagramSteps';
import { RegenerateMapButton } from './RegenerateMapButton';
import {
  type CartographerRun,
  couldNotLoad,
  isStillDrawing,
  type MapState,
  mapState,
  type StoredDiagram,
  useSessionMap,
} from './sessionMap';
import { type UserLayout, useUserLayout } from './userLayout';

// React Flow + ELK are big: load them only when there is a diagram to show.
const DiagramCanvas = lazy(() =>
  import('./DiagramCanvas').then((m) => ({ default: m.DiagramCanvas })),
);

export function SystemDiagram({
  sessionId,
  openNodeId = null,
  onOpenNode,
  onChatNode,
  chatNodeIds,
  onMapChange,
  drafts = [],
}: {
  sessionId: number;
  openNodeId?: string | null;
  onOpenNode?: (node: DiagramNode) => void;
  onChatNode?: (node: DiagramNode) => void;
  chatNodeIds?: ReadonlySet<string>; // nodes with a chat thread: their 💬 shows a dot (#45)
  onMapChange?: () => void; // the map was loaded or changed (the chat list follows it)
  drafts?: Draft[];
}): JSX.Element {
  const userLayout = useUserLayout(sessionId);
  const { runs, run, diagram, expansion, startError, startMap } = useSessionMap();
  const { setLayout } = userLayout;
  const saved = diagram?.layout;
  useEffect(() => {
    if (saved) setLayout(saved);
  }, [saved, setLayout]);

  const graph = diagram?.graph;
  const findings = useMemo(
    () => nodeFindings(graph?.nodes ?? [], runs, drafts),
    [graph, runs, drafts],
  );

  useEffect(() => {
    if (graph) onMapChange?.();
  }, [graph, onMapChange]);

  const progress = mapProgress(sessionId, mapState({ run, diagram, startError }), startMap);
  return (
    <section aria-label="System diagram" className="canvas diagram">
      <DiagramBar
        sessionId={sessionId}
        run={run}
        diagram={diagram}
        drawn={progress === null}
        userLayout={userLayout}
      />
      <div className="diagram-body">
        {/* No progress to show: there is a graph with nodes to draw. */}
        {progress ??
          (graph && (
            <DiagramView
              graph={graph}
              keepView={diagram.grewByItself === true}
              news={run && <MapNews run={run} loadError={diagram.error} />}
              findings={findings}
              userLayout={userLayout}
              expansion={expansion}
              openNodeId={openNodeId}
              onOpenNode={onOpenNode}
              onChatNode={onChatNode}
              chatNodeIds={chatNodeIds}
            />
          ))}
      </div>
    </section>
  );
}

// The drawn map, with the toasts about expanding a node and saving the layout.
function DiagramView({
  graph,
  keepView,
  news,
  findings,
  userLayout,
  expansion,
  openNodeId,
  onOpenNode,
  onChatNode,
  chatNodeIds,
}: {
  graph: Diagram;
  keepView: boolean;
  news: ReactNode;
  findings: Map<string, NodeFindings<Finding>>;
  userLayout: UserLayout;
  expansion: Expansion;
  openNodeId: string | null;
  onOpenNode: ((node: DiagramNode) => void) | undefined;
  onChatNode: ((node: DiagramNode) => void) | undefined;
  chatNodeIds: ReadonlySet<string> | undefined;
}): JSX.Element {
  const { jumpTo, canJump } = useReviewFocus();
  const openSite = useCallback((site: CallSite) => jumpTo(site.file, site.line), [jumpTo]);
  const openFinding = useCallback(
    (f: Finding) => jumpTo(f.file, f.line, { findingId: f.id }),
    [jumpTo],
  );
  return (
    <>
      <Suspense fallback={<DiagramSteps active={3} />}>
        <DiagramCanvas
          graph={graph}
          keepView={keepView}
          layout={userLayout.layout}
          onLayoutChange={userLayout.save}
          refitKey={userLayout.resets}
          findings={findings}
          openNodeId={openNodeId}
          onOpen={onOpenNode}
          onExpand={expansion.start}
          onChat={onChatNode}
          chatNodeIds={chatNodeIds}
          expandingId={expansion.pending?.node.id ?? null}
          onOpenSite={openSite}
          onOpenFinding={openFinding}
          canOpen={canJump}
        />
      </Suspense>
      <div className="diagram-toasts">
        {news}
        <ExpansionStatus expansion={expansion} />
        {userLayout.error !== null && (
          <div role="alert" className="diagram-toast">
            {userLayout.error}
            <button className="btn-subtle" onClick={userLayout.dismiss}>
              Dismiss
            </button>
          </div>
        )}
      </div>
    </>
  );
}

function mapProgress(
  sessionId: number,
  state: MapState,
  startMap: () => Promise<void>,
): JSX.Element | null {
  switch (state.kind) {
    case 'connecting': {
      return (
        <p role="status" className="diagram-message">
          <Spinner /> Loading the system diagram…
        </p>
      );
    }
    case 'no-run': {
      if (state.error === null) return <DiagramSteps active={0} />;
      return (
        <div role="alert" className="diagram-message">
          <DiagramSteps active={0} failed />
          <p>Could not start the Cartographer: {state.error}</p>
          <button type="button" onClick={() => void startMap()}>
            Try again
          </button>
        </div>
      );
    }
    case 'run-failed': {
      return (
        <div role="alert" className="diagram-message">
          <DiagramSteps active={1} failed />
          Cartographer failed: {state.error}. Retry from its card in the Agents sidebar.
        </div>
      );
    }
    case 'building': {
      return (
        <DiagramSteps
          active={state.run.status === 'queued' ? 0 : 1}
          startedAt={state.run.startedAt}
          baseMap={state.run.step === 'base-map'}
        />
      );
    }
    case 'load-failed': {
      return (
        <div role="alert" className="diagram-message">
          <DiagramSteps active={2} failed />
          {couldNotLoad('diagram', state.error)}
        </div>
      );
    }
    case 'missing': {
      return (
        <div className="empty-state diagram-message">
          <Fox sprite={FOX_PEEK} />
          <strong>No map yet</strong>
          There is no map to show for this session. Generate one with Regenerate map.
          <RegenerateMapButton sessionId={sessionId} />
        </div>
      );
    }
    case 'loading': {
      return <DiagramSteps active={2} />;
    }
    case 'loaded': {
      return state.graph.nodes.length > 0 ? null : (
        <div className="empty-state diagram-message">
          <Fox sprite={FOX_PEEK} />
          <strong>Nothing to map</strong>
          The Cartographer found no components in this change.
        </div>
      );
    }
  }
}

// The canvas buttons (and a stale-map notice) sit in a band of their own above the canvas, so the
// lane labels at the canvas's top edge never run under them (#42).
function DiagramBar({
  sessionId,
  run,
  diagram,
  drawn,
  userLayout,
}: {
  sessionId: number;
  run: CartographerRun;
  diagram: StoredDiagram | null;
  drawn: boolean; // a map is on the canvas
  userLayout: UserLayout;
}): JSX.Element {
  const stale = staleMap(run, diagram);
  return (
    <div className="diagram-bar">
      {stale && (
        <div role="status" className="diagram-stale">
          <span>{staleNotice(stale)}</span>
          <RegenerateMapButton sessionId={sessionId} />
        </div>
      )}
      <div className="diagram-actions">
        {drawn && (
          <button
            type="button"
            className="btn-subtle"
            disabled={!userLayout.moved || userLayout.resetting}
            onClick={() => void userLayout.reset()}
            title={
              userLayout.moved
                ? 'Forget the boxes you moved and lay the map out again'
                : 'Drag boxes to rearrange the map. This puts them back.'
            }
          >
            {userLayout.resetting && <Spinner />} Reset layout
          </button>
        )}
        {/* The stale-map notice and the no-map message carry their own Regenerate button, so
            don't show a second one. */}
        {run && !stale && diagram?.missing !== true && (
          <RegenerateMapButton sessionId={sessionId} disabled={isActive(run)} />
        )}
      </div>
    </div>
  );
}

function MapNews({
  run,
  loadError,
}: {
  run: AgentRun;
  loadError: string | undefined;
}): JSX.Element | null {
  if (isStillDrawing(run))
    return (
      <p role="status" className="diagram-toast">
        <Spinner />{' '}
        {run.step === 'slice'
          ? 'Adding what this change brings to the map…'
          : 'Drawing the map again…'}
      </p>
    );
  if (run.status === 'error')
    return (
      <p role="alert" className="diagram-toast">
        Cartographer failed: {run.error}. Retry from its card in the Agents sidebar.
      </p>
    );
  if (loadError !== undefined)
    return (
      <p role="alert" className="diagram-toast">
        {couldNotLoad('finished map', loadError)}
      </p>
    );
  if (isActive(run))
    return (
      <p role="status" className="diagram-toast">
        <Spinner /> This map is complete. The map of main is being updated for the next one…
      </p>
    );
  return null;
}

// The map drawn, if a current Cartographer would draw more than it has.
const staleMap = (run: CartographerRun, diagram: StoredDiagram | null): Diagram | null =>
  diagram?.graph && diagram.graph.nodes.length > 0 && diagram.stale && run?.status === 'done'
    ? diagram.graph
    : null;

function staleNotice(stale: Diagram): string {
  return stale.version === 2
    ? 'This map was drawn by an older Cartographer: no high-level groups to see when zoomed out.'
    : 'This map was drawn by an older Cartographer: no page groups, config lane or link reasons.';
}
