import type { JSX, ReactNode } from 'react';

import { SessionMapProvider } from '../diagram/sessionMap';
import { DraftEditsProvider } from '../sessionState/draftEdits';
import { KeptPreviewProvider } from '../sessionState/keptPreview';
import { ReviewFocusProvider } from '../sessionState/reviewFocus';
import { SessionEventsProvider } from '../sessionState/sessionEvents';
import { LeaveQuestion } from '../ui/LeaveQuestion';
import { aReviewFocus } from './builders';

const focus = aReviewFocus();

export function SessionProviders({ children }: { children: ReactNode }): JSX.Element {
  return (
    <SessionEventsProvider sessionId={1}>
      <SessionMapProvider sessionId={1}>
        <ReviewFocusProvider value={focus}>
          <DraftEditsProvider>
            <KeptPreviewProvider>
              {children}
              <LeaveQuestion />
            </KeptPreviewProvider>
          </DraftEditsProvider>
        </ReviewFocusProvider>
      </SessionMapProvider>
    </SessionEventsProvider>
  );
}
