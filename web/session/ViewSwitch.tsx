import type { JSX } from 'react';

import type { Draft } from '../api';
import { postableCount } from '../sessionState/draftQueue';

export type MainView = 'comments' | 'diagram';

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
          Drafts{' '}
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
