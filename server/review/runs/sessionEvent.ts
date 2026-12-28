import type { ReviewComment } from './comments';
import type { AgentRun, StoredEntry } from './storedRuns';

export type SessionEvent =
  | { event: 'run'; data: AgentRun }
  | { event: 'transcript'; data: { runId: number; agentKey: string } & StoredEntry }
  | { event: 'comment'; data: ReviewComment }
  | { event: 'closed'; data: null };
