import type { JSX } from 'react';

import type { Draft } from '../api';
import { postableCount } from '../sessionState/draftQueue';
import { confirmViewChange } from '../ui/useBlockUnload';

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
  const pick = (to: MainView) => {
    if (to !== view && confirmViewChange()) onView(to);
  };
  return (
    <div className="session-views">
      <div role="group" aria-label="Show" className="segmented">
        <button
          aria-pressed={view === 'comments'}
          onClick={() => pick('comments')}
          title="The drafts to review and post"
        >
          Drafts{' '}
          <span className="badge">
            {postableCount(drafts)}/{drafts.length}
          </span>
        </button>
        <button
          aria-pressed={view === 'diagram'}
          onClick={() => pick('diagram')}
          title="The Cartographer's map of the change"
        >
          Diagram
        </button>
      </div>
    </div>
  );
}
