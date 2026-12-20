import { type JSX, lazy, Suspense, useEffect, useMemo } from 'react';

import { FOX_PEEK } from '../../shared/foxSprites';
import { type NodeFindings, nodeFindings } from '../../shared/nodeFindings';
import type { Diagram, DiagramNode, Draft, Finding } from '../api';
import { isActive } from '../sessionState/sessionEvents';
import { useSessionWords } from '../sessionState/sessionWords';
import { Fox } from '../ui/Fox';
import { Spinner } from '../ui/Spinner';
import { type Expansion, ExpansionStatus } from './diagramExpansion';
import { DiagramSteps } from './DiagramSteps';
import { RegenerateMapButton } from './RegenerateMapButton';
import {
  type CartographerRun,
  couldNotLoad,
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

// Main area (spec §4, §7): the Cartographer's map of this session. Follows the Cartographer's
// run over the session's SSE stream: progress while it maps, then the stored diagram.
// Clicking a node opens it (`onOpenNode`), its 💬 opens it on the Chat tab (`onChatNode`); each
// node can be expanded to pull in its neighbours.
// Nodes are marked with the reviewers' findings in their files (live from the same stream),
// minus `drafts` the user discarded or that were suppressed (#22); each finding opens its line
// (reviewFocus.tsx).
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
  const words = useSessionWords();
  const userLayout = useUserLayout(sessionId);
  const { runs, run, diagram, expansion } = useSessionMap();
  // The saved layout comes with each map loaded.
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

  const progress = mapProgress(sessionId, mapState({ run, diagram }), words.touch);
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
  findings,
  userLayout,
  expansion,
  openNodeId,
  onOpenNode,
  onChatNode,
  chatNodeIds,
}: {
  graph: Diagram;
  findings: Map<string, NodeFindings<Finding>>;
  userLayout: UserLayout;
  expansion: Expansion;
  openNodeId: string | null;
  onOpenNode: ((node: DiagramNode) => void) | undefined;
  onChatNode: ((node: DiagramNode) => void) | undefined;
  chatNodeIds: ReadonlySet<string> | undefined;
}): JSX.Element {
  return (
    <>
      <Suspense fallback={<DiagramSteps active={3} />}>
        <DiagramCanvas
          graph={graph}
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
        />
      </Suspense>
      <ExpansionStatus expansion={expansion} />
      {userLayout.error !== null && (
        <div role="alert" className="diagram-toast">
          {userLayout.error}
          <button className="btn-subtle" onClick={userLayout.dismiss}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

// What the main area shows until there is a map to draw (null once there is): the Cartographer's
// progress, its failure, loading its diagram, a failure to, no map, or an empty map.
function mapProgress(sessionId: number, state: MapState, touch: string): JSX.Element | null {
  switch (state.kind) {
    case 'connecting': {
      return (
        <p role="status" className="diagram-message">
          <Spinner /> Loading the system diagram…
        </p>
      );
    }
    case 'no-run': {
      return (
        <div className="empty-state diagram-message">
          <Fox sprite={FOX_PEEK} />
          <strong>No system diagram yet</strong>
          Re-run everything in the Agents sidebar and the Cartographer will map the components{' '}
          {touch}.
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
