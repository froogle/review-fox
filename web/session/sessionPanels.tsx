import {
  type CSSProperties,
  type JSX,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';

import { keyIsTaken } from '../sessionState/shortcuts';
import { Icon } from '../ui/Icon';
import { type Resize, useResizableWidth } from '../ui/resizable';
import { useStoredFlag } from '../ui/stored';

export interface SessionPanels {
  showRail: boolean;
  toggleRail: () => void;
  railEl: RefObject<HTMLElement | null>;
  railWidth: Resize;
  widths: CSSProperties;
}

const MIN_MAIN = 480;
const MIN_RAIL = 222;

export function useSessionPanels(full: boolean, inFull: boolean): SessionPanels {
  const [railOpen, setRailOpen] = useStoredFlag('review-fox.railOpen', true);
  const railEl = useRef<HTMLElement | null>(null);
  const railWidth = useResizableWidth(railEl, {
    storageKey: 'review-fox.railWidth',
    min: MIN_RAIL,
    max: 480,
    handleSide: 'right',
    room: (el) => (el.parentElement?.clientWidth ?? 0) - MIN_MAIN,
  });
  const widths: CSSProperties =
    railWidth.width === null ? {} : { ['--rail-w' as string]: `${railWidth.width}px` };
  const [railInFull, setRailInFull] = useState(false);
  useEffect(() => {
    if (!full) setRailInFull(false);
  }, [full]);
  const showRail = inFull ? railInFull : railOpen;
  const toggleRail = () => (inFull ? setRailInFull((o) => !o) : setRailOpen(!railOpen));
  useRailKey(toggleRail);
  return { showRail, toggleRail, railEl, railWidth, widths };
}

function useRailKey(toggleRail: () => void) {
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== '[' || keyIsTaken(e)) return;
    e.preventDefault();
    toggleRail();
  });
  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function PanelTab({ panels }: { panels: SessionPanels }): JSX.Element | null {
  if (panels.showRail) return null;
  return (
    <button
      className="panel-tab panel-tab-left"
      aria-label="Show agents and files"
      title="Show the agents and changed files ([)"
      onClick={panels.toggleRail}
    >
      <PanelIcon />
    </button>
  );
}

export function PanelIcon(): JSX.Element {
  return (
    <Icon size={16} strokeWidth={1.5}>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
      <rect x="2.5" y="3.5" width="4" height="9" fill="currentColor" stroke="none" opacity="0.6" />
    </Icon>
  );
}
