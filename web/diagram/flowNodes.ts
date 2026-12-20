import type { NodeFindings } from '../../shared/nodeFindings';
import type { Finding } from '../api';
import {
  boxHandles,
  type ComponentNodeType,
  type FlowNode,
  type GroupHeadNodeType,
  type GroupNodeType,
  HANDLES,
  type LaneNodeType,
  type SummaryNodeType,
} from './diagramNodes';
import { type Arranged, GROUP_HEADER, NODE_HEIGHT, NODE_WIDTH } from './layout/diagramLayout';
import { summaryId, type VisibleMap } from './layout/diagramLod';

// The React Flow nodes for the map as drawn, back to front: lanes, open group boxes, collapsed
// groups and cards, each moved by `shift`.
export function flowNodes(
  lanes: Arranged['lanes'],
  visible: VisibleMap,
  shift: { x: number; y: number },
  findings: Map<string, NodeFindings<Finding>>,
): FlowNode[] {
  return [
    ...lanes.map((l, i): LaneNodeType => ({
      id: `lane:${l.id}`,
      type: 'lane',
      position: { x: l.x + shift.x, y: l.y + shift.y },
      width: l.width,
      height: l.height,
      draggable: false,
      zIndex: -2,
      data: { ...l, first: i === 0 },
    })),
    ...visible.groups.map((g): GroupNodeType => ({
      id: summaryId(g.id),
      type: 'featureGroup',
      position: { x: g.x + shift.x, y: g.y + shift.y },
      width: g.width,
      height: g.height,
      draggable: false,
      zIndex: -1,
      data: { ...g },
    })),
    ...visible.groups.map((g): GroupHeadNodeType => ({
      id: `head:${g.id}`,
      type: 'groupHead',
      position: { x: g.x + shift.x, y: g.y + shift.y },
      width: g.width,
      height: GROUP_HEADER,
      draggable: false,
      data: { ...g },
    })),
    ...visible.summaries.map((g): SummaryNodeType => ({
      id: summaryId(g.id),
      type: 'summary',
      position: { x: g.x + shift.x, y: g.y + shift.y },
      width: g.width,
      height: g.height,
      draggable: false,
      handles: boxHandles(g.width, g.height),
      style: { pointerEvents: 'all' },
      data: { ...g },
    })),
    ...visible.nodes.map(({ x, y, ...n }): ComponentNodeType => ({
      id: n.id,
      type: 'component',
      position: { x: x + shift.x, y: y + shift.y },
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      draggable: true,
      handles: HANDLES,
      // React Flow turns pointer events off on nodes that aren't selectable; ours have buttons.
      style: { pointerEvents: 'all' },
      data: { node: n, findings: findings.get(n.id) },
    })),
  ];
}
