import type { ReactFlowInstance } from '@xyflow/react';
import { type PointerEvent, type RefObject, useRef, useState } from 'react';

import type { FlowNode } from './diagramNodes';
import type { Arranged } from './layout/diagramLayout';
import { reanchor } from './layout/mapView';

interface AnchorInputs {
  box: RefObject<HTMLDivElement | null>;
  flow: RefObject<ReactFlowInstance<FlowNode> | null>;
  fitting: RefObject<{ until: number; reflowed: boolean } | null>;
  compact: Arranged | null;
  collapsedKey: string;
}
interface Anchor {
  shift: { x: number; y: number };
  onPointerMove: (e: PointerEvent) => void;
  onPointerLeave: () => void;
}

// When the level of detail (`collapsedKey`) changes the map (`compact`) reflows; it is moved so
// that what is under the pointer (or the middle of the view) stays where it was on screen. `shift`
// is added to every position drawn. Not while our own fit runs (`fitting`): that frames the
// reflowed map (see useFit). The pointer handlers go on the canvas (`box`).
export function useAnchor({ box, flow, fitting, compact, collapsedKey }: AnchorInputs): Anchor {
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [anchor, setAnchor] = useState({ key: collapsedKey, map: compact, shift: { x: 0, y: 0 } });
  if (anchor.map !== compact) {
    const f = flow.current;
    const el = box.current;
    const reflowed = anchor.key !== collapsedKey;
    const ours = fitting.current;
    const ownFit = ours !== null && performance.now() < ours.until;
    if (ownFit && reflowed) ours.reflowed = true;
    let at = null;
    if (!ownFit && reflowed && f && el) {
      const r = el.getBoundingClientRect();
      at = f.screenToFlowPosition(
        pointer.current ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 },
      );
    }
    setAnchor({
      key: collapsedKey,
      map: compact,
      shift: reanchor(anchor.map, compact, anchor.shift, at),
    });
  }
  return {
    shift: anchor.shift,
    onPointerMove: (e) => (pointer.current = { x: e.clientX, y: e.clientY }),
    onPointerLeave: () => (pointer.current = null),
  };
}
