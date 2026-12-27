import { createContext, type JSX, type ReactNode, useContext, useState } from 'react';

import type { PostedReview, PreviewComment, ReviewEvent, ReviewPreview } from '../api';
import { useBlockUnload } from '../ui/useBlockUnload';

export interface PreviewBasis {
  headSha: string;
  fingerprint: string;
  locations: ReadonlyMap<number, string>;
}

export interface KeptPreview {
  preview: ReviewPreview;
  previous: PostedReview[];
  body: string;
  comments: PreviewComment[];
  event: ReviewEvent;
  another: boolean;
  plain: boolean;
  basis: PreviewBasis;
  summaryKept: boolean;
}

interface PreviewState {
  kept: KeptPreview | null;
  polishMine: boolean;
}

const NO_PREVIEW: PreviewState = { kept: null, polishMine: false };

type PreviewStateOfSession = PreviewState & { sessionId: number | null };

interface SharedPreviewState {
  state: PreviewStateOfSession;
  setState: (change: (old: PreviewStateOfSession) => PreviewStateOfSession) => void;
}

const edited = (kept: KeptPreview | null): boolean =>
  kept !== null &&
  (kept.body !== kept.preview.body ||
    kept.comments.some((c, i) => c.body !== kept.preview.comments[i]?.body));

const Shared = createContext<SharedPreviewState | null>(null);

export function KeptPreviewProvider({ children }: { children: ReactNode }): JSX.Element {
  const [state, setState] = useState<PreviewStateOfSession>({ ...NO_PREVIEW, sessionId: null });
  useBlockUnload(edited(state.kept), { survivesViewChange: true });
  return <Shared.Provider value={{ state, setState }}>{children}</Shared.Provider>;
}

export function useKeptPreview(sessionId: number): PreviewState & {
  update: (change: (old: PreviewState) => Partial<PreviewState>) => void;
  changeKept: (change: (kept: KeptPreview) => Partial<KeptPreview>) => void;
} {
  const shared = useContext(Shared);
  if (!shared) throw new Error('useKeptPreview needs a KeptPreviewProvider');
  const { state, setState } = shared;
  const ifThisSession = (s: PreviewStateOfSession): PreviewState =>
    s.sessionId === sessionId ? s : NO_PREVIEW;
  const update = (change: (old: PreviewState) => Partial<PreviewState>) =>
    setState((old) => ({ ...ifThisSession(old), ...change(ifThisSession(old)), sessionId }));
  return {
    ...ifThisSession(state),
    update,
    changeKept: (change) => update(({ kept }) => ({ kept: kept && { ...kept, ...change(kept) } })),
  };
}
