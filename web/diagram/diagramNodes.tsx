import {
  Handle,
  type Node,
  type NodeHandle,
  type NodeProps,
  Position,
  useViewport,
} from '@xyflow/react';
import type { JSX } from 'react';

import type { NodeFindings } from '../../shared/nodeFindings';
import type { DiagramNode, Finding } from '../api';
import { Icon } from '../ui/Icon';
import { Spinner } from '../ui/Spinner';
import { useCanvas } from './canvasContext';
import { FindingBadges } from './FindingBadges';
import { KindIcon } from './KindIcon';
import { type GroupBox, type Lane, NODE_HEIGHT, NODE_WIDTH } from './layout/diagramLayout';
import type { Summary } from './layout/diagramLod';

// The React Flow nodes of the diagram: lanes, group boxes, collapsed groups and the cards. What
// they share (what is open, the callbacks) comes from the canvas (canvasContext.ts).

export type ComponentNodeType = Node<
  { node: DiagramNode; findings: NodeFindings<Finding> | undefined },
  'component'
>;
export type LaneNodeType = Node<Lane & { first: boolean } & Record<string, unknown>, 'lane'>;
export type GroupNodeType = Node<GroupBox & Record<string, unknown>, 'featureGroup'>;
export type GroupHeadNodeType = Node<GroupBox & Record<string, unknown>, 'groupHead'>;
// A collapsed group (#35): one box standing for everything in it.
export type SummaryNodeType = Node<Summary & Record<string, unknown>, 'summary'>;
export type FlowNode =
  ComponentNodeType | LaneNodeType | GroupNodeType | GroupHeadNodeType | SummaryNodeType;

export const nodeTypes = {
  component: ComponentNode,
  lane: LaneNode,
  featureGroup: GroupNode,
  groupHead: GroupHeadNode,
  summary: SummaryNode,
};
// Where each card's connectors attach (diagramEdges.ts): across lanes left in, right out; inside a
// lane both on the left.
const LINK_POINTS: Pick<NodeHandle & { id: string }, 'id' | 'type' | 'position'>[] = [
  { id: 'in', type: 'target', position: Position.Left },
  { id: 'lane-in', type: 'target', position: Position.Left },
  { id: 'lane-out', type: 'source', position: Position.Left },
  { id: 'out', type: 'source', position: Position.Right },
  // Backward edges (into a lane further left): out on the left, in on the right.
  { id: 'back-out', type: 'source', position: Position.Left },
  { id: 'back-in', type: 'target', position: Position.Right },
  // Inside a group (#34): down to a card in a lower row, bottom to top, left of the expand (+) button.
  { id: 'down-out', type: 'source', position: Position.Bottom },
  { id: 'down-in', type: 'target', position: Position.Top },
];

// The link points on a box of this size: a collapsed group's, or a card's (HANDLES). Given up
// front so edges draw before React Flow measures the boxes.
export const boxHandles = (width: number, height: number): (NodeHandle & { id: string })[] =>
  LINK_POINTS.map((h) => ({ ...h, ...handleAt(h.position, width, height), width: 1, height: 1 }));

// One constant, so every card gets the same object on every render.
export const HANDLES = boxHandles(NODE_WIDTH, NODE_HEIGHT);

// A lane: the dashed separator on its left (not the first) and its label, which stays in view
// at the top of the canvas while the lane is taller than the view. Placed from where the lane is
// drawn, not `data.y`: a reflow shifts the map, and the lane glides there.
function LaneNode({ data, positionAbsoluteY }: NodeProps<LaneNodeType>): JSX.Element {
  const { y: ty, zoom } = useViewport();
  const visibleTop = -ty / zoom;
  const offset = Math.min(
    Math.max(0, visibleTop - positionAbsoluteY + 8),
    Math.max(0, data.height - 48),
  );
  return (
    <div className={`diagram-lane${data.first ? '' : ' separated'}`} aria-hidden>
      <span className="diagram-lane-label" style={{ transform: `translateY(${offset}px)` }}>
        {data.label}
      </span>
    </div>
  );
}

function GroupNode(): JSX.Element {
  return <div className="diagram-group" />;
}

function GroupHeadNode({ data }: NodeProps<GroupHeadNodeType>): JSX.Element {
  const { onCollapseGroup } = useCanvas();
  return (
    <span className="diagram-group-head">
      <span className="diagram-group-label">{data.label}</span>
      <button
        type="button"
        className="diagram-group-collapse nopan nodrag"
        aria-label={`Collapse ${data.label}`}
        title="Show this group as one box"
        onClick={() => onCollapseGroup(data.id)}
      >
        <Icon size={12} strokeWidth={1.75}>
          <path d="M2 2l4 4M6 2.5V6H2.5M14 14l-4-4M10 13.5V10h3.5" />
        </Icon>
      </button>
    </span>
  );
}

function handleAt(side: Position, width: number, height: number): { x: number; y: number } {
  switch (side) {
    case Position.Left: {
      return { x: 0, y: height / 2 };
    }
    case Position.Right: {
      return { x: width - 1, y: height / 2 };
    }
    case Position.Top: {
      return { x: Math.round(width / 3), y: 0 };
    }
    case Position.Bottom: {
      return { x: Math.round(width / 3), y: height - 1 };
    }
  }
}

// Handles (HANDLES) where links attach, all hidden but the cross-lane `in` and `out` of a card.
const handleClass = (id: string, card: boolean): string | undefined => {
  if (card && (id === 'in' || id === 'out')) return undefined;
  return id.startsWith('down') ? 'lane-handle down-handle' : 'lane-handle';
};

function Handles({
  handles,
  card = false,
}: {
  handles: (NodeHandle & { id: string })[];
  card?: boolean;
}): JSX.Element {
  return (
    <>
      {handles.map((h) => (
        <Handle
          key={h.id}
          id={h.id}
          type={h.type}
          position={h.position}
          isConnectable={false}
          className={handleClass(h.id, card)}
        />
      ))}
    </>
  );
}

// A collapsed group (#35): its label (sized to stay legible zoomed out), how many components it
// holds and how many of them changed, and their findings. Click to open it (and frame it).
function SummaryNode({ id, data }: NodeProps<SummaryNodeType>): JSX.Element {
  const { onExpandGroup } = useCanvas();
  const members = `${data.count} component${data.count === 1 ? '' : 's'}`;
  const sub = data.changed > 0 ? `${members} · ${data.changed} changed` : members;
  const findingClass = data.findings ? ` has-findings sev-${data.findings.worst}` : '';
  return (
    <>
      <Handles handles={HANDLES} />
      <button
        type="button"
        className={`diagram-summary nopan${data.changed > 0 ? ' changed' : ''}${findingClass}`}
        aria-label={`Expand ${data.label}`}
        title={`${data.label}: ${sub}`}
        onClick={() => onExpandGroup(data.id)}
      >
        <span className="diagram-summary-label">{data.label}</span>
        <span className="diagram-summary-sub">
          <span>{members}</span>
          {data.changed > 0 && (
            <>
              {' '}
              <span>· {data.changed} changed</span>
            </>
          )}
        </span>
      </button>
      {data.findings && <FindingBadges id={id} label={data.label} findings={data.findings} />}
    </>
  );
}

function ComponentNode({ id, data }: NodeProps<ComponentNodeType>): JSX.Element {
  const { node, findings } = data;
  const { openNodeId, expandingId, chatNodeIds, onOpen, onExpand, onChat } = useCanvas();
  const hasChat = chatNodeIds?.has(id) ?? false; // its 💬 shows a dot (#45)
  const files = node.files.length > 0 ? node.files.join('\n') : 'No files in this repo';
  const findingClass = findings ? ` has-findings sev-${findings.worst}` : '';
  return (
    <>
      <Handles handles={HANDLES.slice(0, 3)} card />
      <button
        className={`card diagram-node nopan${node.changed ? ' changed' : ''}${findingClass}`}
        aria-label={`Open ${node.label}`}
        aria-current={id === openNodeId || undefined}
        title={`${node.label}\n${files}`}
        onClick={() => onOpen(node)}
      >
        <span className="card-icon">
          <KindIcon kind={node.kind} />
        </span>
        <span className="card-body">
          <span className="card-label">{node.label}</span>
          <span className="card-sub">
            {node.kind}
            {node.changed && <span className="diagram-changed"> · changed</span>}
          </span>
        </span>
      </button>
      {/* A sibling of the card button (no nested buttons); its clicks don't open the node. */}
      {findings && <FindingBadges id={id} label={node.label} findings={findings} />}
      <button
        className="diagram-expand nopan nodrag"
        aria-label={`Expand neighbours of ${node.label}`}
        title="Pull in this component's callers and callees"
        disabled={expandingId !== null}
        onClick={() => onExpand(node)}
      >
        {id === expandingId ? <Spinner /> : '+'}
      </button>
      {onChat && (
        <button
          className={`diagram-chat nopan nodrag${hasChat ? ' has-chat' : ''}`}
          aria-label={`Chat about ${node.label}${hasChat ? ' (has a conversation)' : ''}`}
          title="Ask Claude about this component"
          onClick={() => onChat(node)}
        >
          💬
          {hasChat && <span className="dot diagram-chat-dot" aria-hidden />}
        </button>
      )}
      <Handles handles={HANDLES.slice(3)} card />
    </>
  );
}
