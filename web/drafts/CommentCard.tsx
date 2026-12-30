import type { CSSProperties, JSX, MouseEventHandler, ReactNode, Ref } from 'react';

import { hasFix } from '../../shared/fix';
import type { MarkdownJump } from '../ui/Markdown';
import { CardHead, CommentBody, splitTitle, SuggestedFix } from './commentParts';

export function CommentCard({
  comment,
  badge,
  title,
  location,
  agent,
  pill,
  after,
  badges,
  content,
  below,
  rolled = false,
  jump,
  className,
  draftId,
  current = false,
  onClick,
  ref,
  style,
  absoluteLinksOnly = false,
}: {
  comment: { body: string; file: string; suggestedFix: string | null };
  badge: ReactNode;
  title: string | null;
  location: ReactNode;
  agent: string;
  pill?: ReactNode;
  after?: ReactNode;
  badges?: ReactNode;
  content?: ReactNode;
  below?: ReactNode;
  rolled?: boolean;
  jump?: MarkdownJump;
  className?: string;
  draftId?: number;
  current?: boolean;
  onClick?: MouseEventHandler<HTMLLIElement>;
  ref?: Ref<HTMLLIElement> | undefined;
  style?: CSSProperties | undefined;
  absoluteLinksOnly?: boolean;
}): JSX.Element {
  return (
    <li
      ref={ref}
      style={style}
      data-draft-id={draftId}
      tabIndex={-1}
      aria-current={current || undefined}
      className={className}
      onClick={onClick}
    >
      <CardHead
        badge={badge}
        title={title}
        pill={pill}
        after={after}
        absoluteLinksOnly={absoluteLinksOnly}
      />
      {rolled ? (
        location
      ) : (
        <>
          <div className="review-card-meta">
            {location}
            <span className="muted">{agent}</span>
            {badges}
          </div>
          {content ?? (
            <>
              <CommentBody
                text={splitTitle(comment.body).rest}
                {...(jump && { jump })}
                absoluteLinksOnly={absoluteLinksOnly}
              />
              {hasFix(comment.suggestedFix) && (
                <SuggestedFix
                  fix={comment.suggestedFix}
                  file={comment.file}
                  absoluteLinksOnly={absoluteLinksOnly}
                />
              )}
            </>
          )}
          {below}
        </>
      )}
    </li>
  );
}
