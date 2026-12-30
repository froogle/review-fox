import { type JSX, useCallback, useMemo } from 'react';

import { placeOnNodes } from '../../shared/nodeFindings';
import type { CallSite, DiagramNode, Finding, ReviewComment, SessionMapView } from '../api';
import { FileMap, MapSection } from '../diagram/FileMap';
import { splitTitle } from '../drafts/commentParts';
import type { CommentFeed } from './commentFeed';
import { useCommentFeed } from './useCommentFeed';

const ignore = (): void => undefined;

const asFinding = (c: ReviewComment): Finding & { agentName: string } => ({
  id: c.id,
  file: c.file,
  line: c.line,
  endLine: c.endLine,
  severity: c.severity,
  title: splitTitle(c.body).title ?? c.title,
  body: c.body,
  suggestedFix: c.suggestedFix,
  agentName: c.agent.name,
});

export function CommentMap({
  map,
  comment,
  feed,
  onOpenNode = ignore,
  onOpenLocation,
  onOpenSite = ignore,
  theme = 'navy',
}: {
  map: SessionMapView | null;
  comment: ReviewComment;
  feed: CommentFeed;
  onOpenNode?: (node: DiagramNode) => void;
  onOpenLocation?: (comment: ReviewComment) => void;
  onOpenSite?: (site: CallSite) => void;
  theme?: string;
}): JSX.Element {
  const { comments } = useCommentFeed(feed);
  const graph = map?.graph;
  const findings = useMemo(
    () => placeOnNodes(graph?.nodes ?? [], comments.filter((c) => !c.duplicate).map(asFinding)),
    [graph, comments],
  );
  const openFinding = useCallback(
    (finding: Finding) => {
      const found = comments.find((c) => c.id === finding.id);
      if (found) onOpenLocation?.(found);
    },
    [comments, onOpenLocation],
  );
  const canOpen = useCallback(() => onOpenLocation !== undefined, [onOpenLocation]);

  return (
    <div className="review-fox-view" data-theme={theme}>
      {graph ? (
        <FileMap
          graph={graph}
          file={comment.file}
          findings={findings}
          onOpenNode={onOpenNode}
          onOpenSite={onOpenSite}
          onOpenFinding={openFinding}
          canOpen={canOpen}
          note={<p className="diagram-note">{`${comment.file} isn’t on the map`}</p>}
        />
      ) : (
        <MapSection file={comment.file}>
          <p className="diagram-message">No map yet</p>
        </MapSection>
      )}
    </div>
  );
}
