import { useNodes, useReactFlow, useViewportStore } from '@xyflow/react';
import type { ReactNode } from 'react';

import { Icon } from '../ui/Icon';

const SLACK = 8;
const MOST = 0.6;
const PAD = 32;

const SIDES = [
  { side: 'left', word: 'to the left', arrow: 'M10 3 5 8l5 5', x: 1, y: 0 },
  { side: 'right', word: 'to the right', arrow: 'M6 3l5 5-5 5', x: -1, y: 0 },
  { side: 'top', word: 'above', arrow: 'M3 10l5-5 5 5', x: 0, y: 1 },
  { side: 'bottom', word: 'below', arrow: 'M3 6l5 5 5-5', x: 0, y: -1 },
] as const;

export function MoreOfMap(): ReactNode {
  const { transform, width, height } = useViewportStore();
  const [x, y, zoom] = transform;
  const nodes = useNodes();
  const flow = useReactFlow();
  if (width === 0 || nodes.length === 0) return null;
  const b = flow.getNodesBounds(nodes);
  const past = {
    left: -(b.x * zoom + x),
    right: (b.x + b.width) * zoom + x - width,
    top: -(b.y * zoom + y),
    bottom: (b.y + b.height) * zoom + y - height,
  };
  return SIDES.filter(({ side }) => past[side] > SLACK).map(({ side, word, arrow, ...dir }) => {
    const step = (room: number) => Math.min(past[side] + PAD, room * MOST);
    const pan = () =>
      void flow.setViewport(
        { x: x + dir.x * step(width), y: y + dir.y * step(height), zoom },
        { duration: 250 },
      );
    return (
      <div key={side} className={`diagram-more diagram-more-${side}`}>
        <button
          className="nopan"
          aria-label={`Show more of the map ${word}`}
          title={`More of the map ${word}: drag the map, or press here`}
          onClick={pan}
        >
          <Icon size={16} strokeWidth={2}>
            <path d={arrow} />
          </Icon>
        </button>
      </div>
    );
  });
}
