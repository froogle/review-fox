import { ControlButton, Controls, useViewport } from '@xyflow/react';
import { type JSX, useEffect } from 'react';

// React Flow's zoom controls, bottom-right (the legend takes the bottom-left corner), with the
// level of detail (#35) on a map with groups: open every group, or show each top-level group as
// one box.
export function DetailControls({
  grouped,
  onSetAll,
  onFit,
}: {
  grouped: boolean;
  onSetAll: (expanded: boolean) => void;
  onFit: () => void;
}): JSX.Element {
  return (
    <Controls showInteractive={false} showFitView={false} position="bottom-right">
      <ControlButton aria-label="Fit view" title="Fit the map to the view" onClick={onFit}>
        <FitIcon />
      </ControlButton>
      {grouped && (
        <>
          <ControlButton
            aria-label="Expand all"
            title="Expand all groups"
            onClick={() => onSetAll(true)}
          >
            <LodIcon expand />
          </ControlButton>
          <ControlButton
            aria-label="Collapse all"
            title="Collapse all groups"
            onClick={() => onSetAll(false)}
          >
            <LodIcon />
          </ControlButton>
        </>
      )}
    </Controls>
  );
}

// Four boxes (expand all) or one box (collapse all), drawn like the other control icons.
function LodIcon({ expand = false }: { expand?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden>
      {expand ? (
        <path d="M1 1h6v6H1zM9 1h6v6H9zM1 9h6v6H1zM9 9h6v6H9z" />
      ) : (
        <path d="M1 1h14v14H1z" />
      )}
    </svg>
  );
}

function FitIcon() {
  return (
    <svg viewBox="0 0 32 30" aria-hidden>
      <path d="M3.692 4.63c0-.53.4-.938.939-.938h5.215V0H4.708C2.13 0 0 2.054 0 4.63v5.216h3.692V4.631zM27.354 0h-5.2v3.692h5.17c.53 0 .984.4.984.939v5.215H32V4.631A4.624 4.624 0 0027.354 0zm.954 24.83c0 .532-.4.94-.939.94h-5.215v3.768h5.215c2.577 0 4.631-2.13 4.631-4.707v-5.139h-3.692v5.139zm-23.677.94c-.531 0-.939-.4-.939-.94v-5.138H0v5.139c0 2.577 2.13 4.707 4.708 4.707h5.138V25.77H4.631z" />
    </svg>
  );
}

// Reports the zoom (React Flow's viewport, inside the flow) to the level of detail.
export function ZoomWatch({ onZoom }: { onZoom: (zoom: number) => void }): null {
  const { zoom } = useViewport();
  useEffect(() => onZoom(zoom), [zoom, onZoom]);
  return null;
}
