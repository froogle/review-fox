import type { JSX } from 'react';

import type { SessionStep } from '../api';
import { Spinner } from './Spinner';
import { useElapsed } from './useElapsed';

// One progress item of creating or rebasing a session, in an `<ol class="steps">`.
export function Step({ step }: { step: SessionStep }): JSX.Element {
  if (step.status !== 'active') return <li className={`step-${step.status}`}>{step.label}</li>;
  return (
    <li className="step-active">
      <Spinner />
      {step.label} <Elapsed since={step.startedAt} />
    </li>
  );
}

function Elapsed({ since }: { since: string | null }) {
  return <span className="muted">{useElapsed(since) ?? 0}s</span>;
}
