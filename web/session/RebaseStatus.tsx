import { type JSX, type ReactNode, useState } from 'react';

import { postJson, type RebaseResult, type RebaseState, type Session } from '../api';
import type { Rebase } from '../sessionState/rebase';
import { shortSha } from '../sessionState/sessionWords';
import { ErrorState } from '../ui/ErrorState';
import { Spinner } from '../ui/Spinner';
import { Step } from '../ui/Step';
import { useAction } from '../ui/useAction';

// Progress while rebasing, the failed step on failure, and the outcome with re-run offers.
export function RebaseStatus({ session, rebase }: { session: Session; rebase: Rebase }): ReactNode {
  const state = session.rebase;
  const local = session.kind === 'local';
  const startError = rebase.error !== null && (
    <ErrorState
      title={local ? 'Could not refresh the snapshot' : 'Could not start the rebase'}
      error={rebase.error}
    />
  );
  if (!state) return startError;
  if (state.status === 'running') {
    return (
      <>
        <ol className="steps" aria-label={local ? 'Refreshing snapshot' : 'Rebasing session'}>
          {state.steps.map((s) => (
            <Step key={s.label} step={s} />
          ))}
        </ol>
        {rebase.error !== null && (
          <ErrorState
            title={
              local
                ? 'Could not check the refresh, still trying'
                : 'Could not check the rebase, still trying'
            }
            error={rebase.error}
          />
        )}
      </>
    );
  }
  return (
    <>
      {state.status === 'failed' ? (
        <RebaseFailed state={state} local={local} rebase={rebase} />
      ) : (
        <RebaseOutcome state={state} session={session} rebase={rebase} />
      )}
      {startError}
    </>
  );
}

// The step it failed at; the session stays where it was. Retry or dismiss.
function RebaseFailed({
  state,
  local,
  rebase,
}: {
  state: RebaseState;
  local: boolean;
  rebase: Rebase;
}) {
  const failed = state.steps.find((s) => s.status === 'failed');
  const verb = local ? 'Refresh' : 'Rebase';
  return (
    <div role="alert" className="error-state">
      {failed ? `${verb} failed at “${failed.label}”` : `${verb} failed`}. The session is still at{' '}
      <span className="mono">{shortSha(state.fromHead)}</span>.<pre>{state.error}</pre>
      <span className="row">
        <button onClick={() => void rebase.start()} disabled={rebase.busy}>
          {rebase.busy && <Spinner />}
          Retry
        </button>
        <button className="btn-subtle" onClick={() => void rebase.dismiss()}>
          Dismiss
        </button>
      </span>
    </div>
  );
}

// Where the session went and what became of its drafts, with a re-run offer for each agent that
// reviewed the old code.
function RebaseOutcome({
  state,
  session,
  rebase,
}: {
  state: RebaseState;
  session: Session;
  rebase: Rebase;
}) {
  const local = session.kind === 'local';
  const r = state.result;
  if (!r) throw new Error('A finished rebase has no result');
  return (
    <section className="panel" aria-label={local ? 'Refresh result' : 'Rebase result'}>
      <RebaseSummary result={r} fromHead={state.fromHead} local={local} />
      {r.rerun.length > 0 && (
        <>
          <p className="muted">These agents reviewed the old {local ? 'snapshot' : 'commits'}:</p>
          <span className="row">
            {r.rerun.map((a) => (
              <RerunButton key={a.key} sessionId={session.id} agent={a} />
            ))}
          </span>
        </>
      )}
      <button className="btn-subtle" onClick={() => void rebase.dismiss()}>
        Dismiss
      </button>
    </section>
  );
}

function RebaseSummary({
  result: r,
  fromHead,
  local,
}: {
  result: RebaseResult;
  fromHead: string;
  local: boolean;
}) {
  if (local && r.toHead === fromHead) return <p>No changes since the last snapshot.</p>;
  const old = local ? 'snapshot' : 'head';
  return (
    <p>
      {local ? 'Snapshot refreshed to' : 'Rebased onto'}{' '}
      <span className="mono">{shortSha(r.toHead)}</span>: {r.reanchored} drafts re-anchored,{' '}
      {r.flagged} flagged{r.flagged > 0 && ' (their lines changed; see the draft queue)'}.{' '}
      {r.changedFiles.length === 0
        ? `No files changed since the old ${old}.`
        : `${r.changedFiles.length} files changed since the old ${old}.`}
    </p>
  );
}

function RerunButton({
  sessionId,
  agent,
}: {
  sessionId: number;
  agent: { key: string; name: string };
}): JSX.Element {
  const [started, setStarted] = useState(false);
  const { pending, error, run } = useAction(async () => {
    await postJson(`/api/sessions/${sessionId}/agents/${agent.key}/run`);
    setStarted(true);
  });
  if (started) return <span className="muted">{agent.name} started</span>;
  return (
    <>
      <button disabled={pending} onClick={() => void run()}>
        {pending && <Spinner />}
        Re-run {agent.name}
      </button>
      {error !== null && <span role="alert">{error}</span>}
    </>
  );
}
