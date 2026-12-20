import { type JSX, type ReactNode, useState } from 'react';

import { FOX_HAPPY, FOX_SNIFF } from '../../shared/foxSprites';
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
  drafts: number;
}): ReactNode {
  const running = runs?.some(isActive) ?? false;
  const [seenRunning, setSeenRunning] = useState(running);
  if (running && !seenRunning) setSeenRunning(true);
  if (!seenRunning || running || runs === null) return null;
  const reviewers = runs.filter((r) => r.agentKey !== 'cartographer').length;
  return (
    <p className="review-finished" aria-live="polite">
      <Fox sprite={FOX_HAPPY} scale={1} />
      {`Review finished: ${count(drafts, 'draft')} from ${count(reviewers, 'reviewer')}.`}
    </p>
  );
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
