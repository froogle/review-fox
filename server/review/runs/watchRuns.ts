import { EventQueue } from '../../agents/runner';
import type { ReviewComment } from './comments';
import type { SessionEvent } from './sessionEvent';
import type { AgentRun } from './storedRuns';

export type ReviewEvent =
  { type: 'comment'; comment: ReviewComment } | { type: 'agent-ended'; run: AgentRun };

export interface RunWatch {
  events: AsyncIterable<ReviewEvent>;
  track(runs: AgentRun[]): void;
  close(): void;
}

type Kept = Extract<SessionEvent, { event: 'comment' | 'run' }>;

const ended = (run: AgentRun) => run.status === 'done' || run.status === 'error';

const kept = (e: SessionEvent): e is Kept =>
  e.event === 'comment' || (e.event === 'run' && ended(e.data));

export function watchRuns(
  subscribe: (fn: (e: SessionEvent) => void) => () => void,
  signal: AbortSignal,
): RunWatch {
  const queue = new EventQueue<ReviewEvent>();
  const open = new Set<number>();
  let early: Kept[] | null = [];
  let finished = false;

  const end = (run: AgentRun) => {
    open.delete(run.id);
    queue.push({ type: 'agent-ended', run });
  };

  const deliver = (e: Kept) => {
    if (e.event === 'comment' && open.has(e.data.runId)) {
      queue.push({ type: 'comment', comment: e.data });
    }
    if (e.event === 'run' && open.has(e.data.id)) end(e.data);
  };

  const settle = () => {
    if (open.size === 0) close();
  };

  const unsubscribe = subscribe((e) => {
    if (finished || !kept(e)) return;
    if (early) {
      early.push(e);
      return;
    }
    deliver(e);
    settle();
  });

  function close() {
    if (finished) return;
    finished = true;
    early = null;
    unsubscribe();
    signal.removeEventListener('abort', close);
    queue.end();
  }

  function track(runs: AgentRun[]) {
    if (finished || !early) return;
    for (const run of runs) open.add(run.id);
    for (const e of early) deliver(e);
    early = null;
    for (const run of runs) if (open.has(run.id) && ended(run)) end(run);
    settle();
  }

  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();

  return { events: queue, track, close };
}
