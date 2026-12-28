import { useCallback, useSyncExternalStore } from 'react';

import type { ReviewComment } from '../api';
import type { CommentFeed } from './commentFeed';

export function useCommentFeed(feed: CommentFeed): {
  comments: ReviewComment[];
  reviewing: boolean;
} {
  const subscribe = useCallback((fn: () => void) => feed.subscribe(fn), [feed]);
  const comments = useSyncExternalStore(subscribe, () => feed.comments());
  const reviewing = useSyncExternalStore(subscribe, () => feed.reviewing());
  return { comments, reviewing };
}
