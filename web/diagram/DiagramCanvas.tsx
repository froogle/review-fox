import '@xyflow/react/dist/base.css';

import {
  Background,
  BackgroundVariant,
  type Edge,
  ReactFlow,
  type ReactFlowInstance,
} from '@xyflow/react';
import { type JSX, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import type { NodeFindings } from '../../shared/nodeFindings';
import type { Diagram, DiagramLayout, DiagramNode, Finding } from '../api';
import { CanvasProvider } from './canvasContext';
import { DetailControls, ZoomWatch } from './DetailControls';
import { useFit } from './diagramFit';
import { type FlowNode, nodeTypes } from './diagramNodes';
import { usePopovers } from './diagramPopovers';
import { DiagramSteps } from './DiagramSteps';
import { EdgeTip } from './EdgeTip';
import { DiagramLegend } from './FindingBadges';
import { flowNodes } from './flowNodes';
import { diagramEdges, focusOf, type LinkEnd } from './layout/diagramEdges';
import { arrange, type AutoLayout, layoutDiagram } from './layout/diagramLayout';
import {
  collapsedGroups,
  compactMap,
  summaryId,
  type VisibleMap,
  visibleMap,
  ZOOM_LEVELS,
} from './layout/diagramLod';
import { clearLabels, mapBoxes, textScale } from './layout/edgeLabels';
import {
  detail,
  dropLayout,
  FIT_PADDING,
  initialDetail,
  MIN_FIT_ZOOM,
  MIN_FIT_ZOOM_GROUPED,
} from './layout/mapView';
import { MoreOfMap } from './MoreOfMap';
import { edgeTypes } from './PlacedEdge';
import { useAnchor } from './useAnchor';
import { useTween } from './useTween';

// A press that moves less than this is a click (opens the node), not a drag.
const DRAG_THRESHOLD = 4;
const LABEL_ONLY_BELOW = 0.8;

// The laid-out diagram (lazy chunk: React Flow + ELK). Step progress shows while ELK runs the
// first time; later layouts (after an expansion) keep the old picture until the new one is ready.
// `findings`: review findings per node id (shared/nodeFindings.ts).
// Nodes sit in their layer's lane (#23), inside their group's box. Cards can be dragged: the
// drop is reported through `onLayoutChange` (position, and the lane/group it landed in), and
// `layout` (the user's saved layout) wins over the automatic one. `refitKey` changes re-frame
// the view (Reset layout); a drop doesn't.
export function DiagramCanvas({
  graph,
  layout,
  onLayoutChange,
  refitKey,
  findings,
  openNodeId,
  onOpen,
  onExpand,
  onChat,
  chatNodeIds,
  expandingId,
  onFitHeight,
}: {
  graph: Diagram;
  layout: DiagramLayout;
  onLayoutChange: (layout: DiagramLayout) => void;
  refitKey: number;
  findings: Map<string, NodeFindings<Finding>>;
  openNodeId: string | null;
  onOpen: ((node: DiagramNode) => void) | undefined;
  onExpand: (node: DiagramNode) => void;
  onChat: ((node: DiagramNode) => void) | undefined;
  chatNodeIds: ReadonlySet<string> | undefined; // nodes with a chat thread (#45)
  expandingId: string | null;
  onFitHeight?: ((px: number) => void) | undefined;
}): JSX.Element {
  const flow = useRef<ReactFlowInstance<FlowNode> | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  // The card being dragged and where it is now (lanes and groups follow it live).
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  // Set by a drag, so the click that ends it doesn't open the node.
  const dragged = useRef(false);
  const {
    findingsOpen,
    edgeTip,
    toggleFindings,
    closeFindings,
    closePopovers,
    showTip,
    leaveEdge,
  } = usePopovers(openNodeId, box);
  // Hovering a card (or a collapsed group) focuses it (#28); otherwise the open node is the focus.
  const [hovered, setHovered] = useState<string | null>(null);
  // Level of detail (#35, mapView.ts).
  const [{ level, overrides }, setDetail] = useReducer(detail, undefined, initialDetail);
  const userMoving = useRef(false);
  const onZoom = useCallback((zoom: number) => {
    box.current?.style.setProperty('--zoom', String(zoom));
    box.current?.style.setProperty('--far', String(textScale(zoom)));
    box.current?.classList.toggle('far', zoom < LABEL_ONLY_BELOW);
    setDetail({ type: 'zoom', zoom, byUser: userMoving.current });
  }, []);
  const { placed, error } = useAutoLayout(graph);

  // As laid out with the saved layout, with the groups collapsed at this level of detail drawn as
  // compact boxes (#42; what a drop is judged against), and as drawn (plus the card being dragged).
  const settled = useMemo(() => placed && arrange(placed, layout), [placed, layout]);
  const openGroup = settled?.nodes.find((n) => n.id === openNodeId)?.group;
  const collapsed = useMemo(
    () => collapsedGroups(settled?.groups ?? [], level, overrides, openGroup),
    [settled, level, overrides, openGroup],
  );
  const compact = useMemo(() => settled && compactMap(settled, collapsed), [settled, collapsed]);
  const drawn = useMemo(
    () => settled && (drag ? compactMap(settled, collapsed, drag) : compact),
    [settled, collapsed, drag, compact],
  );
  // Set while our own fit runs (useFit), so the reflow it causes isn't anchored (useAnchor).
  const fitting = useRef<{ until: number; reflowed: boolean } | null>(null);
  // Identifies the set (any fixed order will do).
  const collapsedKey = [...collapsed].toSorted((a, b) => a.localeCompare(b)).join('\0');
  const { shift, onPointerMove, onPointerLeave } = useAnchor({
    box,
    flow,
    fitting,
    compact,
    collapsedKey,
  });
  const open = useCallback(
    (node: DiagramNode) => {
      if (!dragged.current) onOpen?.(node);
    },
    [onOpen],
  );

  // What is drawn at this level of detail: open groups, collapsed ones, the cards outside them,
  // and the links between those (joined where they run between the same two things).
  const visible = useMemo(
    () => drawn && visibleMap(drawn, collapsed, graph.edges, findings),
    [drawn, collapsed, graph, findings],
  );
  const shownEdges = useMemo(() => visible?.edges ?? [], [visible]);
  const focusId =
    hovered ?? (openNodeId === null ? null : (visible?.rep.get(openNodeId) ?? openNodeId));
  const focus = useMemo(() => focusOf(shownEdges, focusId), [shownEdges, focusId]);
  // For the fit (an effect): the map as the fit will see it.
  const fitInputs = {
    settled,
    overrides,
    openNodeId,
    shift,
    edges: graph.edges,
    rep: visible?.rep,
  };
  const live = useRef(fitInputs);
  live.current = fitInputs;
  const collapseGroup = useCallback(
    (id: string) => setDetail({ type: 'set', ids: [id], expanded: false }),
    [],
  );
  // Opening a collapsed group by hand also frames it.
  const expandGroup = useCallback((id: string) => {
    setDetail({ type: 'set', ids: [id], expanded: true });
    requestAnimationFrame(() => {
      void flow.current?.fitView({
        nodes: [{ id: summaryId(id) }],
        padding: FIT_PADDING,
        maxZoom: 1,
        duration: 250,
      });
    });
  }, []);
  // Expand all / Collapse all also re-frame the map, on every press (#64).
  const [refits, setRefits] = useState(0);
  // The map reflows as the boxes glide: the fit frames it, and a fit on nodes frames it once more
  // when they have settled (see useFit).
  const setAll = (expanded: boolean) => {
    fitting.current = { until: performance.now() + 400, reflowed: true };
    setDetail({ type: 'set', ids: (drawn?.groups ?? []).map((g) => g.id), expanded });
    setRefits((n) => n + 1);
  };

  const shared = useMemo(
    () => ({
      openNodeId,
      expandingId,
      chatNodeIds,
      findingsOpen,
      onOpen: open,
      onExpand,
      onChat,
      onToggleFindings: toggleFindings,
      onCloseFindings: closeFindings,
      onCollapseGroup: collapseGroup,
      onExpandGroup: expandGroup,
    }),
    [
      openNodeId,
      expandingId,
      chatNodeIds,
      findingsOpen,
      open,
      onExpand,
      onChat,
      toggleFindings,
      closeFindings,
      collapseGroup,
      expandGroup,
    ],
  );
  const nodes = useMemo(
    () => (drawn && visible ? flowNodes(drawn.lanes, visible, shift, findings) : []),
    [drawn, visible, shift, findings],
  );
  // Moving between levels of detail, everything glides to its new place (not while dragging).
  const tweened = useTween(nodes, collapsedKey);
  // Each node's size is set, and given as measured too: React Flow holds a fit on nodes until
  // every node is measured, and a node object it hasn't seen counts as unmeasured until its size
  // changes on screen. So a re-frame on nodes runs at once, even when nothing changed size (#64).
  // Boxes out of focus are dimmed here, so a hover keeps `nodes` and each node's data.
  const shown = useMemo<FlowNode[]>(
    () =>
      (drag ? nodes : tweened).map((n) => ({
        ...n,
        ...(focus && isBox(n) && !focus.has(n.id) && { className: 'dimmed' }),
        measured: { width: n.width ?? 0, height: n.height ?? 0 },
      })),
    [drag, nodes, tweened, focus],
  );

  // Dragging moves the card live; the drop is saved as the card's position plus the lane and
  // group under it.
  const onNodeDrag = useCallback(
    (_: unknown, node: FlowNode) => {
      dragged.current = true;
      setDrag({ id: node.id, x: node.position.x - shift.x, y: node.position.y - shift.y });
    },
    [shift],
  );
  const onNodeDragStop = useCallback(
    (_: unknown, node: FlowNode) => {
      setDrag(null);
      // The click that ends the drag comes next; let it pass first.
      setTimeout(() => (dragged.current = false), 0);
      if (!settled || !compact || !visible || node.type !== 'component') return;
      onLayoutChange(
        dropLayout({ settled, compact, visible, shift }, layout, node.id, node.position),
      );
    },
    [settled, compact, visible, shift, layout, onLayoutChange],
  );
  const tipped = edgeTip ? `e${edgeTip.index}` : null;
  const ends = useMemo(() => linkEnds(visible), [visible]);
  const boxes = useMemo(() => mapBoxes(visible, drawn?.lanes), [visible, drawn]);
  const labelScale = textScale(ZOOM_LEVELS[level - 1] ?? 0);
  const edges = useMemo<Edge[]>(
    () =>
      clearLabels(diagramEdges(shownEdges, ends, focusId), boxes, focusId !== null, labelScale).map(
        (e) =>
          e.id === tipped
            ? { ...e, className: `${e.className ?? ''} tipped`.trim(), zIndex: 2 }
            : e,
      ),
    [shownEdges, ends, boxes, focusId, tipped, labelScale],
  );

  // Re-frame after a new layout, when a node is opened or closed, after Expand all / Collapse
  // all, and whenever the canvas resizes (the split, the rail, the window): the open node
  // with its direct neighbours, or the whole map. Both keys only grow, so their sum changes
  // whenever either does.
  const fitFloor =
    placed !== null && placed.groups.length > 0 ? MIN_FIT_ZOOM_GROUPED : MIN_FIT_ZOOM;
  useFit({
    box,
    flow,
    fitting,
    live,
    placed,
    openNodeId,
    refitKey: refitKey + refits,
    fitFloor,
    onHeight: onFitHeight,
  });

  if (error !== null && error !== '')
    return <p role="alert">Could not lay out the diagram: {error}</p>;
  if (!placed) return <DiagramSteps active={3} />;
  const tipEdge = edgeTip ? visible?.edges[edgeTip.index] : undefined;
  return (
    <div className="diagram-canvas">
      <div
        ref={box}
        className="diagram-flow"
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
      >
        <CanvasProvider value={shared}>
          <ReactFlow
            nodes={shown}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onInit={(f) => (flow.current = f)}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            nodeDragThreshold={DRAG_THRESHOLD}
            onNodeMouseEnter={(_, n) => isBox(n) && setHovered(n.id)}
            onNodeMouseLeave={() => setHovered(null)}
            onEdgeMouseEnter={(e, edge) => showTip(e, edge, false)}
            onEdgeMouseLeave={leaveEdge}
            onEdgeClick={(e, edge) => showTip(e, edge, true)}
            // Only user pans/zooms carry an event; our own refits don't close the popovers.
            onMoveStart={(e) => {
              if (!e) return;
              userMoving.current = true;
              closePopovers();
            }}
            onMoveEnd={() => (userMoving.current = false)}
            fitView
            fitViewOptions={{ padding: FIT_PADDING, maxZoom: 1, minZoom: fitFloor }}
            minZoom={onFitHeight ? fitFloor : 0.2}
            nodesConnectable={false}
            elementsSelectable={false}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
            <DetailControls grouped={placed.groups.length > 0} onSetAll={setAll} />
            <ZoomWatch onZoom={onZoom} />
            <MoreOfMap />
          </ReactFlow>
        </CanvasProvider>
        {edgeTip && visible && tipEdge && (
          <EdgeTip
            graph={graph}
            summaries={visible.summaries}
            edge={tipEdge}
            x={edgeTip.x}
            y={edgeTip.y}
          />
        )}
      </div>
      <DiagramLegend />
    </div>
  );
}

// What links run between, and hovering focuses: a card or a collapsed group.
const isBox = (n: FlowNode) => n.type === 'component' || n.type === 'summary';

// ELK's layout of `graph`, run again when it changes (lazily: diagramLayout.ts).
function useAutoLayout(graph: Diagram): { placed: AutoLayout | null; error: string | null } {
  const [placed, setPlaced] = useState<AutoLayout | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    layoutDiagram(graph).then(
      (p) => current && setPlaced(p),
      (e: unknown) => {
        if (current) setError(errorMessage(e));
      },
    );
    return () => {
      current = false;
    };
  }, [graph]);
  return { placed, error };
}

// What the links run between: the cards, and the collapsed groups as boxes of their own.
const linkEnds = (visible: VisibleMap | null): LinkEnd[] => [
  ...(visible?.nodes ?? []),
  ...(visible?.summaries ?? []).map((g) => ({
    id: summaryId(g.id),
    layer: g.layer,
    x: g.x,
    y: g.y,
    changed: g.changed > 0,
    ...(g.parent !== undefined && { group: g.parent }),
  })),
];
