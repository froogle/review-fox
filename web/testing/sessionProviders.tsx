import type { JSX, ReactNode } from 'react';

import { KeptPreviewProvider } from '../sessionState/keptPreview';
import { ReviewFocusProvider } from '../sessionState/reviewFocus';
import { SessionEventsProvider } from '../sessionState/sessionEvents';
import { aReviewFocus } from './builders';

const focus = aReviewFocus();

export function SessionProviders({ children }: { children: ReactNode }): JSX.Element {
  return (
    <SessionEventsProvider sessionId={1}>
      <ReviewFocusProvider value={focus}>
        <KeptPreviewProvider>{children}</KeptPreviewProvider>
      </ReviewFocusProvider>
    </SessionEventsProvider>
  );
}
