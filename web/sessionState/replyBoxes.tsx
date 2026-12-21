import { createContext, type JSX, type ReactNode, useContext, useState } from 'react';

import { useBlockUnload } from '../ui/useBlockUnload';

interface ReplyBox {
  text: string;
  busy: boolean; // a reply or resolve is being sent
  warning: string | null; // the last reply posted but isn't published
  error: string | null;
  retry: boolean; // Retry resolve is offered
}

const EMPTY: ReplyBox = { text: '', busy: false, warning: null, error: null, retry: false };

type Boxes = ReadonlyMap<string, ReplyBox>;

interface ReplyBoxes {
  boxes: Boxes;
  setBoxes: (change: (boxes: Boxes) => Boxes) => void;
}

const Shared = createContext<ReplyBoxes | null>(null);

export function ReplyBoxesProvider({ children }: { children: ReactNode }): JSX.Element {
  const [boxes, setBoxes] = useState<Boxes>(() => new Map());
  useBlockUnload(
    [...boxes].some(([, box]) => box.busy || box.text.trim() !== ''),
    {
      survivesViewChange: true,
    },
  );
  return <Shared.Provider value={{ boxes, setBoxes }}>{children}</Shared.Provider>;
}

// One thread's box. `update` changes the box as it is by then, so a request that finishes after
// its box left the page can still call it; after `forget` it starts from an empty box.
export function useReplyBox(nodeId: string): {
  box: ReplyBox;
  update: (change: Partial<ReplyBox>) => void;
  forget: () => void;
} {
  const shared = useContext(Shared);
  if (!shared) throw new Error('useReplyBox needs a ReplyBoxesProvider');
  const { boxes, setBoxes } = shared;
  return {
    box: boxes.get(nodeId) ?? EMPTY,
    update: (change) =>
      setBoxes((old) => new Map(old).set(nodeId, { ...(old.get(nodeId) ?? EMPTY), ...change })),
    forget: () => setBoxes((old) => new Map([...old].filter(([id]) => id !== nodeId))),
  };
}
