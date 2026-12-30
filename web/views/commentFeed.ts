import { SEVERITIES } from '../../shared/nodeFindings';
import type { AgentRun, ReviewComment } from '../api';

export type FeedRun = Pick<AgentRun, 'id' | 'agentKey' | 'status'>;

export type FeedEvent =
  { type: 'comment'; comment: ReviewComment } | { type: 'agent-ended'; run: FeedRun };

export interface CommentFeed {
  add(event: FeedEvent): void;
  comments(): ReviewComment[];
  reviewing(): boolean;
  failed(): FeedRun[];
  subscribe(fn: () => void): () => void;
}

const rank = (c: ReviewComment) => SEVERITIES.indexOf(c.severity);

const byOrder = (a: ReviewComment, b: ReviewComment) =>
  [rank(a) - rank(b), a.file.localeCompare(b.file), a.line - b.line, a.id - b.id].find(
    (difference) => difference !== 0,
  ) ?? 0;

const isEnded = (run: FeedRun) => run.status === 'done' || run.status === 'error';

export function commentFeed(runs: FeedRun[]): CommentFeed {
  const byId = new Map<number, ReviewComment>();
  const waiting = new Set(runs.filter((run) => !isEnded(run)).map((run) => run.id));
  const listeners = new Set<() => void>();
  let sorted: ReviewComment[] = [];
  let failed = runs.filter((run) => run.status === 'error');

  return {
    add(event) {
      if (event.type === 'comment') {
        byId.set(event.comment.id, event.comment);
        sorted = [...byId.values()].toSorted(byOrder);
      } else if (waiting.delete(event.run.id) && event.run.status === 'error') {
        failed = [...failed, event.run];
      }
      for (const listener of listeners) listener();
    },
    comments: () => sorted,
    reviewing: () => waiting.size > 0,
    failed: () => failed,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
