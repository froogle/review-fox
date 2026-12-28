import { createContext, useContext } from 'react';

import type { DiagramNode, Finding } from '../api';
import type { FindingsOpen } from './diagramPopovers';

// What every box on the map shares, set by DiagramCanvas. A box finds its own part by its id, so
// opening a node or a findings list doesn't rebuild the map's nodes.
interface CanvasShared {
  openNodeId: string | null;
  expandingId: string | null; // one node expands at a time
  chatNodeIds: ReadonlySet<string> | undefined; // nodes with a chat thread (#45)
  findingsOpen: FindingsOpen | null;
  onOpen: (node: DiagramNode) => void;
  onExpand: ((node: DiagramNode) => void) | undefined;
  onChat: ((node: DiagramNode) => void) | undefined;
  onToggleFindings: (id: string, above: boolean) => void;
  onCloseFindings: () => void;
  onCollapseGroup: (groupId: string) => void;
  onExpandGroup: (groupId: string) => void;
  onOpenFinding: (finding: Finding) => void;
  canOpen: (file: string) => boolean;
}

const Shared = createContext<CanvasShared | null>(null);
export const CanvasProvider = Shared.Provider;

export function useCanvas(): CanvasShared {
  const shared = useContext(Shared);
  if (!shared) throw new Error('useCanvas needs a CanvasProvider');
  return shared;
}
