import type { JSX } from 'react';

import type { Draft } from '../api';
import { postableCount } from '../sessionState/draftQueue';

// What the session's main area shows (#78): the drafts list, or the whole map.
export type MainView = 'comments' | 'diagram';

// The Comments | Diagram switch at the top of the main area. Comments' badge counts the drafts
// that would be posted, of all.
export function ViewSwitch({
  view,
  onView,
  drafts,
}: {
  view: MainView;
  onView: (view: MainView) => void;
  drafts: Draft[];
}): JSX.Element {
  return (
    <div className="session-views">
      <div role="group" aria-label="Show" className="segmented">
        <button
          aria-pressed={view === 'comments'}
          onClick={() => onView('comments')}
          title="The drafts to review and post"
        >
          Comments{' '}
          <span className="badge">
            {postableCount(drafts)}/{drafts.length}
          </span>
        </button>
        <button
          aria-pressed={view === 'diagram'}
          onClick={() => onView('diagram')}
          title="The Cartographer's map of the change"
        >
          Diagram
        </button>
      </div>
    </div>
  );
}
