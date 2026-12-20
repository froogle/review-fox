import type { JSX } from 'react';

import { FOX_PONDER } from '../../shared/foxSprites';
import type { AgentStep } from '../api';
import { Fox } from '../ui/Fox';
import { minSec, useElapsed } from '../ui/useElapsed';

// Progress of a request an agent answers (Explain, node chat): the step and the time so far.

const STEPS = {
  starting: 'Sending',
  waiting: 'Starting the agent',
  queued: 'Waiting for a free agent slot (5 agents are running)',
  working: 'Claude is reading the code',
};

export function AgentProgress({
  step,
  startedAt,
}: {
  step: 'starting' | AgentStep;
  startedAt: number;
}): JSX.Element {
  const s = useElapsed(startedAt) ?? 0; // never null: there is a start
  return (
    <p role="status" className="agent-progress">
      <Fox sprite={FOX_PONDER} /> {STEPS[step]}… <span className="faint">{minSec(s)}</span>
    </p>
  );
}
