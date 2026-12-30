import { type JSX, lazy, type ReactNode, Suspense, useMemo, useState } from 'react';

import { mapAroundFile, type NodeFindings } from '../../shared/nodeFindings';
import type { CallSite, Diagram, DiagramLayout, DiagramNode, Finding } from '../api';
import { Spinner } from '../ui/Spinner';

const DiagramCanvas = lazy(() =>
  import('./DiagramCanvas').then((m) => ({ default: m.DiagramCanvas })),
);

const EMPTY_LAYOUT: DiagramLayout = { positions: {}, layers: {}, groups: {} };

export function FileMap({
  graph,
  file,
  findings,
  onOpenNode,
  onOpenSite,
  onOpenFinding,
  canOpen,
  onExpand,
  expandingId = null,
  note,
  children,
}: {
  graph: Diagram;
  file: string;
  findings: Map<string, NodeFindings<Finding>>;
  onOpenNode: (node: DiagramNode) => void;
  onOpenSite: (site: CallSite) => void;
  onOpenFinding: (finding: Finding) => void;
  canOpen: (file: string) => boolean;
  onExpand?: ((node: DiagramNode) => void) | undefined;
  expandingId?: string | null;
  note?: ReactNode;
  children?: ReactNode;
}): JSX.Element {
  const cut = useMemo(() => mapAroundFile(graph, file), [graph, file]);
  const [layout, setLayout] = useState(EMPTY_LAYOUT);
  const [height, setHeight] = useState<number | null>(null);

  return (
    <MapSection file={file} height={height}>
      {cut.nodes.length === 0 ? (
        note
      ) : (
        <Suspense fallback={<LoadingMap />}>
          <DiagramCanvas
            graph={cut}
            layout={layout}
            onLayoutChange={setLayout}
            refitKey={0}
            findings={findings}
            openNodeId={null}
            onOpen={onOpenNode}
            onExpand={onExpand}
            onChat={undefined}
            chatNodeIds={undefined}
            expandingId={expandingId}
            onFitHeight={setHeight}
            onOpenSite={onOpenSite}
            onOpenFinding={onOpenFinding}
            canOpen={canOpen}
          />
          {children}
        </Suspense>
      )}
    </MapSection>
  );
}

export function MapSection({
  file,
  height = null,
  children,
}: {
  file: string;
  height?: number | null;
  children: ReactNode;
}): JSX.Element {
  return (
    <section
      aria-label={`Map around ${file}`}
      className="diagram draft-diagram"
      style={height === null ? undefined : { ['--map-h' as string]: `${height}px` }}
    >
      {children}
    </section>
  );
}

export const LoadingMap = (): JSX.Element => (
  <p role="status" className="diagram-message">
    <Spinner /> Loading the map…
  </p>
);
