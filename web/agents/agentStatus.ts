// How an agent run's state reads in the UI: the CSS class for its status, and the one-line
// label on its card and in its detail drawer.
import type { AgentRun } from '../api';

const LABEL = { queued: 'Queued', working: 'Working', error: 'Error' } as const;

// The status class (web/styles/components.css) that colours it.
export function statusClass(run: AgentRun): string {
  if (run.status === 'error') return 'status-error';
  if (run.status !== 'done') return 'status-working';
  if (run.verdict === 'blocker') return 'status-blocker';
  return run.verdict === 'clean' ? 'status-pass' : 'status-error';
}

export function statusLabel(run: AgentRun): string {
  if (run.verdict === 'no-rules') return run.summary?.split('\n', 1)[0] ?? 'No rules found'; // first line; detail shows the rest
  if (run.status !== 'done') return LABEL[run.status];
  // The follow-up agent (#23) answers threads; it doesn't judge the PR.
  if (run.agentKey === 'follow-up') return run.summary ?? 'Done';
  return run.verdict === 'blocker' ? 'Blocker found' : 'No blockers';
}

// A token total for a card: exact below 1,000, else in thousands (24.7k).
export function formatTokens(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`;
}

// An exact count; 'en' so the separators don't depend on the machine.
function exactCount(v: number): string {
  return v.toLocaleString('en');
}

// The input split, output and turns (#88); undefined (no tooltip) for a run without the split.
export function tokenBreakdown(run: AgentRun): string | undefined {
  const { freshInputTokens: fresh, cacheReadTokens: read, cacheCreationTokens: write } = run;
  const turns = run.numTurns;
  if (fresh === null || read === null || write === null || turns === null) return undefined;
  const parts = [
    `fresh input ${exactCount(fresh)}`,
    `cache read ${exactCount(read)}`,
    `cache write ${exactCount(write)}`,
    `output ${exactCount(run.outputTokens)}`,
    `${exactCount(turns)} turn${turns === 1 ? '' : 's'}`,
  ];
  return parts.join(' · ');
}
