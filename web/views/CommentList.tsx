import { type JSX, memo } from 'react';

import type { ReviewComment } from '../api';
import { CommentCard } from '../drafts/CommentCard';
import { LocationChip, splitTitle } from '../drafts/commentParts';
import { Fold } from '../drafts/Fold';
import { where } from '../ui/where';
import type { CommentFeed } from './commentFeed';
import { useCommentFeed } from './useCommentFeed';

type OpenLocation = (comment: ReviewComment) => void;

const neverOpen = (): void => undefined;

export function CommentList({
  feed,
  onOpenLocation,
  theme = 'navy',
}: {
  feed: CommentFeed;
  onOpenLocation?: OpenLocation;
  theme?: string;
}): JSX.Element {
  const { comments, reviewing, failed } = useCommentFeed(feed);
  const repeats = comments.filter((c) => c.duplicate);
  const cards = (list: ReviewComment[]) =>
    list.map((c) => <FeedCard key={c.id} comment={c} onOpenLocation={onOpenLocation} />);
  return (
    <div className="review-fox-view" data-theme={theme}>
      <ul aria-label="Comments" className="rows review-cards">
        {cards(comments.filter((c) => !c.duplicate))}
      </ul>
      {repeats.length > 0 && (
        <Fold
          label={`${repeats.length} ${repeats.length === 1 ? 'repeat' : 'repeats'} of earlier comments`}
        >
          <ul aria-label="Repeated comments" className="rows review-cards">
            {cards(repeats)}
          </ul>
        </Fold>
      )}
      {failed.length > 0 && (
        <p role="alert">
          {`${failed.length} ${failed.length === 1 ? 'reviewer' : 'reviewers'} failed: ${failed.map((r) => r.agentKey).join(', ')}`}
        </p>
      )}
      {reviewing ? (
        <p role="status">Reviewing…</p>
      ) : (
        comments.length === 0 && failed.length === 0 && <p role="status">No comments yet</p>
      )}
    </div>
  );
}

const FeedCard = memo(function DrawCard({
  comment,
  onOpenLocation,
}: {
  comment: ReviewComment;
  onOpenLocation: OpenLocation | undefined;
}): JSX.Element {
  const label = where(comment.file, {
    line: comment.line,
    endLine: comment.endLine ?? comment.line,
  });
  return (
    <CommentCard
      comment={comment}
      className={`review-card sev-${comment.severity}`}
      badge={
        <span className={`badge badge-solid sev-${comment.severity}`}>{comment.severity}</span>
      }
      title={splitTitle(comment.body).title}
      location={
        <LocationChip
          label={label}
          title={label}
          open={false}
          disabled={!onOpenLocation}
          onOpen={() => onOpenLocation?.(comment)}
          onClose={neverOpen}
        />
      }
      agent={comment.agent.name}
      absoluteLinksOnly
    />
  );
});
