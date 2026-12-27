import {
  createContext,
  type JSX,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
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

export interface LostEdit {
  draft: Draft;
  edit: DraftEdit;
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
  let lost: LostEdit[] = [];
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
    lost: () => lost,
    set: (id: number, edit: DraftEdit | null) => {
      edits.set(id, edit);
      changed();
    },
    drop: (ids: readonly number[], newlyLost: readonly LostEdit[]) => {
      for (const id of ids) edits.delete(id);
      if (newlyLost.length > 0) lost = [...lost, ...newlyLost];
      changed();
    },
    dismiss: (id: number) => {
      lost = lost.filter((l) => l.draft.id !== id);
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

export function useDropGoneDraftEdits(sessionId: number, all: readonly Draft[]): void {
  const store = useShared();
  const shown = useRef(all);
  useEffect(() => {
    const before = shown.current;
    shown.current = all;
    const gone: number[] = [];
    const lost: LostEdit[] = [];
    for (const id of store.ids()) {
      const now = all.find((d) => d.id === id);
      if (now?.state === 'posted') gone.push(id);
      if (now !== undefined && now.state !== 'suppressed') continue;
      gone.push(id);
      const edit = store.get(id) ?? null;
      const draft = now ?? before.find((d) => d.id === id);
      if (edit !== null && draft !== undefined) lost.push({ draft, edit });
    }
    if (gone.length === 0) return;
    for (const id of gone) forgetStored(keyOf({ sessionId, id }), 'session');
    store.drop(gone, lost);
  }, [store, all, sessionId]);
}

export function useLostDraftEdits(): { lost: readonly LostEdit[]; dismiss: (id: number) => void } {
  const store = useShared();
  return { lost: useSyncExternalStore(store.subscribe, store.lost), dismiss: store.dismiss };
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
