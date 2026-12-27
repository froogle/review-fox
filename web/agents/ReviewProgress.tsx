import type { JSX, ReactNode } from 'react';

import { FOX_HAPPY, FOX_SNIFF, FOX_SORRY } from '../../shared/foxSprites';
import type { AgentRun } from '../api';
import { isActive } from '../sessionState/sessionEvents';
import { Fox } from '../ui/Fox';
import { minSec, useElapsed } from '../ui/useElapsed';
import { formatTokens, statusClass, statusLabel } from './agentStatus';

export function ReviewProgress({ runs }: { runs: AgentRun[] }): JSX.Element {
  const finished = runs.filter((r) => !isActive(r)).length;
  return (
    <section aria-label="Review progress" className="panel review-progress">
      <Fox sprite={FOX_SNIFF} scale={4} />
      <p role="status">
        The agents are reading the change: {finished} of {runs.length} finished. Their drafts show
        here as they arrive.
      </p>
      <ul aria-label="Agents at work" className="rows review-progress-list">
        {runs.map((run) => (
          <AgentLine key={run.agentKey} run={run} />
        ))}
      </ul>
    </section>
  );
}

export function ReviewFinished({
  runs,
  drafts,
}: {
  runs: AgentRun[] | null;
  drafts: number | null;
}): ReactNode {
  if (runs === null || drafts === null || runs.some(isActive)) return null;
  const reviewers = runs.filter(isReviewer);
  if (reviewers.length === 0) return null;
  const failed = reviewers.filter((r) => r.status === 'error').length;
  return (
    <p className="review-finished" aria-live="polite">
      <Fox sprite={failed === 0 ? FOX_HAPPY : FOX_SORRY} scale={1} />
      {finishedText(drafts, reviewers.length, failed)}
    </p>
  );
}

const isReviewer = (r: AgentRun) =>
  r.agentKey !== 'cartographer' && r.agentKey !== 'follow-up' && r.verdict !== 'no-rules';

function finishedText(drafts: number, total: number, failed: number): string {
  if (failed === 0)
    return `Review finished: ${count(drafts, 'draft')} from ${count(total, 'reviewer')}.`;
  if (failed === 1 && total === 1) return 'Review finished, but its one reviewer failed.';
  if (failed === total) return `Review finished, but all ${total} reviewers failed.`;
  return `Review finished, but ${failed} of ${total} reviewers failed: ${count(drafts, 'draft')} from ${total - failed}.`;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function AgentLine({ run }: { run: AgentRun }) {
  const running = useElapsed(isActive(run) ? run.startedAt : null);
  const took =
    run.finishedAt === null
      ? null
      : (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000;
  const secs = running ?? took;
  return (
    <li className={statusClass(run)}>
      <span className="dot" />
      <strong>{run.name}</strong>
      <span className="review-progress-state">{statusLabel(run)}</span>
      <span className="muted mono">
        {secs === null || run.status === 'queued' ? '' : `${minSec(Math.round(secs))} · `}
        {formatTokens(run.inputTokens + run.outputTokens)} tokens
      </span>
    </li>
  );
}
