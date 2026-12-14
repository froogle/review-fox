import type { JSX } from 'react';

import type { ReviewThread } from '../api';
import { ReviewThreadView } from '../drafts/ReviewThreadView';
import { isExpanded, type ThreadDisplay } from './threadDisplay';

// A GitHub review thread in the code, expanded, collapsed and hidden through the thread display.
export function DisplayedThread({
  thread,
  display,
}: {
  thread: ReviewThread;
  display: ThreadDisplay;
}): JSX.Element {
  return (
    <ReviewThreadView
      thread={thread}
      expanded={isExpanded(display.state, thread.id)}
      onToggle={() => display.toggle(thread.id)}
      onHide={() => display.hide(thread.id)}
    />
  );
}
