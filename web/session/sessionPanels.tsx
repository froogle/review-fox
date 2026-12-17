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
  widths: CSSProperties; // the rail's resized width, as the session grid's custom property
}

// Also in web/session/session.css (.session: --main-min, --rail-fit), which caps the width drawn,
// and added up there in the width under which the area below the header scrolls.
const MIN_MAIN = 480; // the main area keeps at least this much beside the rail
const MIN_RAIL = 200;

// The session shell's side panel, the rail: whether it shows, its toggle, and its width. It
// resizes from its inner edge; the main area keeps at least MIN_MAIN.
// `inFull`: the code view is showing code.
export function useSessionPanels(full: boolean, inFull: boolean): SessionPanels {
  const [railOpen, setRailOpen] = useStoredFlag('review-fox.railOpen', true);
  const railEl = useRef<HTMLElement | null>(null);
  const railWidth = useResizableWidth(railEl, {
    storageKey: 'review-fox.railWidth',
    min: MIN_RAIL,
    max: 480,
    edge: 'right',
    room: (el) => (el.parentElement?.clientWidth ?? 0) - MIN_MAIN,
  });
  const widths: CSSProperties =
    railWidth.width === null ? {} : { ['--rail-w' as string]: `${railWidth.width}px` };
  // The rail is hidden in the code view unless opened there; outside it, the user's
  // (remembered) choice stands.
  const [railInFull, setRailInFull] = useState(false);
  useEffect(() => {
    if (!full) setRailInFull(false);
  }, [full]);
  const showRail = inFull ? railInFull : railOpen;
  const toggleRail = () => (inFull ? setRailInFull((o) => !o) : setRailOpen(!railOpen));
  useRailKey(toggleRail);
  return { showRail, toggleRail, railEl, railWidth, widths };
}

// `[` toggles the rail, unless typing (or Monaco) has the key.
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

// The slim edge tab a closed rail leaves, which opens it again.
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

// A window outline with the left column filled: the rail the button opens.
export function PanelIcon(): JSX.Element {
  return (
    <Icon size={16} strokeWidth={1.5}>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
      <rect x="2.5" y="3.5" width="4" height="9" fill="currentColor" stroke="none" opacity="0.6" />
    </Icon>
  );
}
