import type { JSX, ReactNode } from 'react';

import { SessionMapProvider } from '../diagram/sessionMap';
import { ReviewFocusProvider } from '../sessionState/reviewFocus';
import { SessionEventsProvider } from '../sessionState/sessionEvents';
import { aReviewFocus } from './builders';

const focus = aReviewFocus();

// What SessionView puts around every part of a session, for rendering one part on its own:
// session 1's event stream and map, and a review focus that goes nowhere. A test about the focus puts its
// own ReviewFocusProvider inside.
export function SessionProviders({ children }: { children: ReactNode }): JSX.Element {
  return (
    <SessionEventsProvider sessionId={1}>
      <SessionMapProvider sessionId={1}>
        <ReviewFocusProvider value={focus}>{children}</ReviewFocusProvider>
      </SessionMapProvider>
    </SessionEventsProvider>
  );
}
