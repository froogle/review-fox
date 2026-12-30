import type { ReactFlowInstance } from '@xyflow/react';
import { type RefObject, useEffect, useRef } from 'react';

import type { FlowNode } from './diagramNodes';
import type { AutoLayout } from './layout/diagramLayout';
import { type FitTarget, fitTarget, fittedHeight } from './layout/mapView';

interface FitInputs {
  box: RefObject<HTMLDivElement | null>;
  flow: RefObject<ReactFlowInstance<FlowNode> | null>;
  fitting: RefObject<{ until: number } | null>;
  live: RefObject<Parameters<typeof fitTarget>[0]>;
  placed: AutoLayout | null;
  keepView: boolean;
  openNodeId: string | null;
  refitKey: number;
  fitFloor: number;
  onHeight?: ((px: number) => void) | undefined;
}

export function useFit(inputs: FitInputs): void {
  const { box, flow, fitting, live, placed, openNodeId, refitKey, fitFloor, onHeight } = inputs;
  const keepView = useRef(inputs.keepView);
  keepView.current = inputs.keepView;
  const shown = useRef(openNodeId);
  const fitted = useRef(placed);
  useEffect(() => {
    const switched = shown.current !== null && openNodeId !== null && shown.current !== openNodeId;
    shown.current = openNodeId;
    const grewInView = keepView.current && fitted.current !== null && fitted.current !== placed;
    fitted.current = placed;
    const el = box.current;
    if (!el || !placed) return;
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => (frame = requestAnimationFrame(fit)));
    };
    const fit = () => {
      const f = flow.current;
      // Nothing to fit in a hidden canvas (0×0): a fit to it ends in a NaN viewport.
      if (!f || el.clientWidth === 0) return;
      // The zoom changes the level of detail, and so the map: that reflow is framed here, not
      // anchored (see useAnchor).
      fitting.current = { until: performance.now() + 400 };
      const height = onHeight && fittedHeight(live.current, el.clientWidth, fitFloor);
      if (onHeight && height !== null && height !== undefined) onHeight(height);
      const target = fitTarget(
        live.current,
        { width: el.clientWidth, height: el.clientHeight },
        fitFloor,
      );
      if (!target) return;
      show(f, target);
    };
    // Linear keeps the zoom exact on the way (the default dips it, and can change the level of
    // detail); the default ease still applies.
    const pan = () => {
      const f = flow.current;
      const open = live.current.openNodeId;
      const n = f && open !== null ? f.getInternalNode(live.current.rep?.get(open) ?? open) : null;
      if (!f || !n) return;
      const { x, y } = n.internals.positionAbsolute;
      const width = n.measured.width ?? n.width ?? 0;
      const height = n.measured.height ?? n.height ?? 0;
      void f.setCenter(x + width / 2, y + height / 2, {
        zoom: f.getZoom(),
        duration: 300,
        interpolate: 'linear',
      });
    };
    if (switched) frame = requestAnimationFrame(() => (frame = requestAnimationFrame(pan)));
    else if (!grewInView) refit();
    // A ResizeObserver reports the size when it starts observing: after a switch, a report of the
    // size the canvas had then is no resize. A hidden canvas (0×0) is refit once it is shown.
    const sizeOf = () => `${el.clientWidth}×${el.clientHeight}`;
    let unchanged = switched || grewInView ? sizeOf() : null;
    const ro = new ResizeObserver(() => {
      if (unchanged === sizeOf()) return;
      unchanged = null;
      refit();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [box, flow, fitting, live, placed, openNodeId, refitKey, fitFloor, onHeight]);
}

function show(f: ReactFlowInstance<FlowNode>, target: FitTarget): void {
  void f.setViewport(target.viewport, { duration: 200 });
}
