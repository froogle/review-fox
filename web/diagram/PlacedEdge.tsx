import { BaseEdge, type Edge, type EdgeProps, getBezierPath } from '@xyflow/react';
import type { JSX } from 'react';

import { bezierAt } from './layout/edgeLabels';

type PlacedEdgeType = Edge<{ labelT: number }, 'placed'>;

function PlacedEdge({
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
  data,
  label,
  markerEnd,
  interactionWidth,
}: EdgeProps<PlacedEdgeType>): JSX.Element {
  const [path] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  const at = bezierAt({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, data?.labelT ?? 0.5);
  return (
    <BaseEdge
      path={path}
      label={label}
      labelX={at.x}
      labelY={at.y}
      {...(markerEnd !== undefined && { markerEnd })}
      {...(interactionWidth !== undefined && { interactionWidth })}
    />
  );
}

export const edgeTypes = { placed: PlacedEdge };
