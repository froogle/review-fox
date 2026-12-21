import { createContext, type JSX, type ReactNode, useContext, useEffect, useState } from 'react';

import type { Draft } from '../api';
import { forgetStored, readStored, writeStored } from '../ui/stored';
import { useBlockUnload } from '../ui/useBlockUnload';

export interface DraftEdit {
  title: string;
  rest: string;
}

type EditedDraft = Pick<Draft, 'sessionId' | 'id'>;

const keyOf = (d: EditedDraft) => `review-fox.draftEdit.${d.sessionId}.${d.id}`;

const isDraftEdit = (v: unknown): v is DraftEdit =>
  typeof v === 'object' &&
  v !== null &&
  'title' in v &&
  typeof v.title === 'string' &&
  'rest' in v &&
  typeof v.rest === 'string';

const garbledKeptEdit = (): null => null;

function readKeptEdit(d: EditedDraft): DraftEdit | null {
  const raw = readStored(keyOf(d), 'session');
  if (raw === null) return null;
  try {
    const edit: unknown = JSON.parse(raw);
    return isDraftEdit(edit) ? edit : null;
  } catch {
    return garbledKeptEdit();
  }
}

type Edits = ReadonlyMap<number, DraftEdit | null>;

interface DraftEdits {
  edits: Edits;
  setEdits: (change: (edits: Edits) => Edits) => void;
}

const Shared = createContext<DraftEdits | null>(null);

export function DraftEditsProvider({ children }: { children: ReactNode }): JSX.Element {
  const [edits, setEdits] = useState<Edits>(() => new Map());
  useBlockUnload(
    [...edits].some(([, edit]) => edit !== null),
    { survivesViewChange: true },
  );
  return <Shared.Provider value={{ edits, setEdits }}>{children}</Shared.Provider>;
}

export function useDraftEdit(draft: EditedDraft): {
  kept: DraftEdit | null;
  keep: (edit: DraftEdit | null) => void;
} {
  const shared = useContext(Shared);
  if (!shared) throw new Error('useDraftEdit needs a DraftEditsProvider');
  const { edits, setEdits } = shared;
  const known = edits.has(draft.id);
  useEffect(() => {
    if (!known)
      setEdits((old) =>
        old.has(draft.id) ? old : new Map(old).set(draft.id, readKeptEdit(draft)),
      );
  }, [known, draft, setEdits]);
  return {
    kept: known ? (edits.get(draft.id) ?? null) : readKeptEdit(draft),
    keep: (edit) => {
      if (edit === null) forgetStored(keyOf(draft), 'session');
      else writeStored(keyOf(draft), JSON.stringify(edit), 'session');
      setEdits((old) => new Map(old).set(draft.id, edit));
    },
  };
}
