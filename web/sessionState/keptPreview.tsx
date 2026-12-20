import { createContext, type JSX, type ReactNode, useContext, useState } from 'react';

import type { PostedReview, ReviewEvent, ReviewPreview } from '../api';

// The session's review preview, kept when the posting dialog closes (#15): reopening Post review…
// shows it as it was left, without consolidating again. SessionView provides it above the drafts
// panel, which goes away when hidden. In a provider, not the session layout's state, so typing the
// summary redraws only the posting UI. In memory only: leaving the session or reloading forgets it.
export interface KeptPreview {
  preview: ReviewPreview; // as built
  previous: PostedReview[]; // the reviews posted before it was built
  body: string; // the summary as the reviewer left it
  event: ReviewEvent;
  another: boolean; // "Post another review"
}

interface Kept {
  kept: KeptPreview | null;
}

const NOTHING: Kept = { kept: null };

// Tagged with its session: SessionView isn't remounted for another session, so a mismatch is ignored.
type Tagged = Kept & { sessionId: number | null };

const Shared = createContext<{
  state: Tagged;
  setState: (change: (old: Tagged) => Tagged) => void;
} | null>(null);

export function KeptPreviewProvider({ children }: { children: ReactNode }): JSX.Element {
  const [state, setState] = useState<Tagged>({ ...NOTHING, sessionId: null });
  return <Shared.Provider value={{ state, setState }}>{children}</Shared.Provider>;
}

// This session's kept preview. `update` changes it as it is by then, so a request that finishes
// after the dialog closed can still call it.
export function useKeptPreview(sessionId: number): Kept & {
  update: (change: (old: Kept) => Partial<Kept>) => void;
} {
  const shared = useContext(Shared);
  if (!shared) throw new Error('useKeptPreview needs a KeptPreviewProvider');
  const { state, setState } = shared;
  const mine = (t: Tagged): Kept => (t.sessionId === sessionId ? t : NOTHING);
  return {
    ...mine(state),
    update: (change) => setState((old) => ({ ...mine(old), ...change(mine(old)), sessionId })),
  };
}
