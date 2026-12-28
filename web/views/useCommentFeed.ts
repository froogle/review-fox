import { useCallback, useSyncExternalStore } from 'react';

import type { ReviewComment } from '../api';
import type { CommentFeed, FeedRun } from './commentFeed';

export function useCommentFeed(feed: CommentFeed): {
  comments: ReviewComment[];
  reviewing: boolean;
  failed: FeedRun[];
} {
  const subscribe = useCallback((fn: () => void) => feed.subscribe(fn), [feed]);
  const comments = useSyncExternalStore(subscribe, () => feed.comments());
  const reviewing = useSyncExternalStore(subscribe, () => feed.reviewing());
  const failed = useSyncExternalStore(subscribe, () => feed.failed());
  return { comments, reviewing, failed };
}
