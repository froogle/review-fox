import { createContext, type JSX, type ReactNode, useContext, useState } from 'react';

import type { PostedReview, ReviewEvent, ReviewPreview } from '../api';

export interface PreviewBasis {
  headSha: string;
  fingerprint: string;
  locations: ReadonlyMap<number, string>;
}

export interface KeptPreview {
  preview: ReviewPreview;
  previous: PostedReview[];
  body: string;
  event: ReviewEvent;
  another: boolean;
  plain: boolean;
  basis: PreviewBasis;
}

interface Kept {
  kept: KeptPreview | null;
  polishMine: boolean;
}

const NOTHING: Kept = { kept: null, polishMine: false };

type KeptForSession = Kept & { sessionId: number | null };

interface SharedKept {
  state: KeptForSession;
  setState: (change: (old: KeptForSession) => KeptForSession) => void;
}

const Shared = createContext<SharedKept | null>(null);

export function KeptPreviewProvider({ children }: { children: ReactNode }): JSX.Element {
  const [state, setState] = useState<KeptForSession>({ ...NOTHING, sessionId: null });
  return <Shared.Provider value={{ state, setState }}>{children}</Shared.Provider>;
}

export function useKeptPreview(sessionId: number): Kept & {
  update: (change: (old: Kept) => Partial<Kept>) => void;
} {
  const shared = useContext(Shared);
  if (!shared) throw new Error('useKeptPreview needs a KeptPreviewProvider');
  const { state, setState } = shared;
  const ifThisSession = (s: KeptForSession): Kept => (s.sessionId === sessionId ? s : NOTHING);
  return {
    ...ifThisSession(state),
    update: (change) =>
      setState((old) => ({ ...ifThisSession(old), ...change(ifThisSession(old)), sessionId })),
  };
}
