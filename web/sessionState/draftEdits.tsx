import {
  createContext,
  type JSX,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Draft } from '../api';
import { forgetStored, readStored, writeStored } from '../ui/stored';
import { useBlockUnload } from '../ui/useBlockUnload';

export interface DraftEdit {
  title: string;
  rest: string;
  fix?: string;
}

type EditedDraft = Pick<Draft, 'sessionId' | 'id' | 'state'>;

const keepNothing = (): void => undefined;

const editable = (d: Pick<Draft, 'state'>) => d.state !== 'posted' && d.state !== 'suppressed';

const keyOf = (d: Pick<Draft, 'sessionId' | 'id'>) => `review-fox.draftEdit.${d.sessionId}.${d.id}`;

const isDraftEdit = (v: unknown): v is DraftEdit =>
  typeof v === 'object' &&
  v !== null &&
  'title' in v &&
  typeof v.title === 'string' &&
  'rest' in v &&
  typeof v.rest === 'string' &&
  (!('fix' in v) || typeof v.fix === 'string');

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

function editStore() {
  const edits = new Map<number, DraftEdit | null>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    get: (id: number) => edits.get(id),
    ids: () => [...edits.keys()],
    held: () => {
      for (const edit of edits.values()) if (edit !== null) return true;
      return false;
    },
    set: (id: number, edit: DraftEdit | null) => {
      edits.set(id, edit);
      changed();
    },
    drop: (ids: readonly number[]) => {
      for (const id of ids) edits.delete(id);
      changed();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

type DraftEdits = ReturnType<typeof editStore>;

const Shared = createContext<DraftEdits | null>(null);

export function DraftEditsProvider({ children }: { children: ReactNode }): JSX.Element {
  const [store] = useState(editStore);
  useBlockUnload(useSyncExternalStore(store.subscribe, store.held), { survivesViewChange: true });
  return <Shared.Provider value={store}>{children}</Shared.Provider>;
}

function useShared(): DraftEdits {
  const shared = useContext(Shared);
  if (!shared) throw new Error('useDraftEdit needs a DraftEditsProvider');
  return shared;
}

export function useDropGoneDraftEdits(sessionId: number, live: readonly Draft[]): void {
  const store = useShared();
  useEffect(() => {
    const gone = store.ids().filter((id) => live.every((d) => d.id !== id));
    if (gone.length === 0) return;
    for (const id of gone) forgetStored(keyOf({ sessionId, id }), 'session');
    store.drop(gone);
  }, [store, live, sessionId]);
}

export function useHeldEditCount(ids: readonly number[]): number {
  const store = useShared();
  return useSyncExternalStore(
    store.subscribe,
    () => ids.filter((id) => (store.get(id) ?? null) !== null).length,
  );
}

export function useDraftEdit(draft: EditedDraft): {
  kept: DraftEdit | null;
  keep: (edit: DraftEdit | null) => void;
} {
  const store = useShared();
  const entry = useSyncExternalStore(store.subscribe, () => store.get(draft.id));
  const open = editable(draft);
  useEffect(() => {
    if (!open) forgetStored(keyOf(draft), 'session');
    else if (entry === undefined) store.set(draft.id, readKeptEdit(draft));
  }, [open, entry, draft, store]);
  if (!open) return { kept: null, keep: keepNothing };
  return {
    kept: entry === undefined ? readKeptEdit(draft) : entry,
    keep: (edit) => {
      if (edit === null) forgetStored(keyOf(draft), 'session');
      else writeStored(keyOf(draft), JSON.stringify(edit), 'session');
      store.set(draft.id, edit);
    },
  };
}
