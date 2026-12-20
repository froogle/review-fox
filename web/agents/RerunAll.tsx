import { type JSX, useEffect, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { FOX_SHAKE } from '../../shared/foxSprites';
import {
  type AgentRun,
  getJson,
  postJson,
  type RebaseResult,
  type RemoteHead,
  type Session,
  type SessionStep,
} from '../api';
import type { Rebase } from '../sessionState/rebase';
import { isActive } from '../sessionState/sessionEvents';
import { shortSha } from '../sessionState/sessionWords';
import { Fox } from '../ui/Fox';
import { Step } from '../ui/Step';
import { type Head, RerunDialog } from './RerunDialog';

// Re-run everything (#33), in the Agents sidebar header: after a confirm listing what will run,
// rebase onto the PR's new commits (if its head moved and the user keeps that ticked) or refresh
// a local session's snapshot, then re-run every reviewer and the Cartographer (POST /rerun-all).
// Agents queue behind the server's shared limit; their cards update as usual.

// A re-run in progress, as what has happened so far; its steps are worked out from this (stepsOf).
interface Running {
  refreshStartedAt: string | null; // null: no refresh or rebase was asked for
  refreshed: string | null; // what the refresh or rebase did, once it is done
  agentsStartedAt: string | null;
  started: AgentRun[] | null;
  error: string | null;
  regenerateBaseMap: boolean;
  wholePr: boolean; // review the whole PR, not only what is new (#79)
}

type Phase = { kind: 'idle' } | { kind: 'confirm' } | ({ kind: 'running' } & Running);

export function RerunAll({
  session,
  rebase,
  runs,
}: {
  session: Session;
  rebase: Rebase;
  runs: AgentRun[];
}): JSX.Element {
  const local = session.kind === 'local';
  const { phase, setPhase, run } = useRerunPhase(session, rebase);
  const { head, checkHead } = useHeadCheck(session.id);

  function openConfirm() {
    setPhase({ kind: 'confirm' });
    if (!local) checkHead();
  }

  const active = runs.some(isActive);
  const progress =
    phase.kind === 'running' && phase.started ? countEnded(phase.started, runs) : null;
  const over =
    phase.kind === 'running' &&
    (phase.error !== null || (progress !== null && progress.ended === progress.total));
  const busy = phase.kind === 'running' && !over;

  return (
    <>
      <button
        className="btn-subtle"
        onClick={openConfirm}
        disabled={active || busy || rebase.busy || phase.kind === 'confirm'}
        title={
          active
            ? 'Wait for the running agents to finish'
            : 'Re-run every reviewer and rebuild the diagram'
        }
      >
        Re-run everything
      </button>
      {phase.kind === 'confirm' && (
        <RerunDialog
          session={session}
          head={head}
          reviewers={runs.filter((r) => r.agentKey !== 'cartographer')}
          onConfirm={({ doRebase, wholePr, rebuildMap }) =>
            void run(local || (head.state === 'moved' && doRebase), { rebuildMap, wholePr })
          }
          onCancel={() => setPhase({ kind: 'idle' })}
        />
      )}
      {phase.kind === 'running' && (
        <Progress
          steps={stepsOf(phase, local)}
          error={phase.error}
          progress={progress}
          over={over}
          onDismiss={() => setPhase({ kind: 'idle' })}
        />
      )}
    </>
  );
}

// Whether the PR's head has moved, asked of GitHub when the confirm opens.
function useHeadCheck(sessionId: number) {
  const [head, setHead] = useState<Head>({ state: 'checking' });
  function checkHead() {
    setHead({ state: 'checking' });
    getJson<RemoteHead>(`/api/sessions/${sessionId}/remote-head`).then(
      (h) => setHead(h.changed ? { state: 'moved', headSha: h.headSha } : { state: 'same' }),
      (e: unknown) => setHead({ state: 'error', error: errorMessage(e) }),
    );
  }
  return { head, checkHead };
}

// The re-run itself: the refresh or rebase first (when asked for), then starting the agents.
// `run` starts it; the effect carries on once the rebase, which useRebase polls, has settled.
function useRerunPhase(session: Session, rebase: Rebase) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });

  async function run(
    refreshFirst: boolean,
    { rebuildMap, wholePr }: { rebuildMap: boolean; wholePr: boolean },
  ) {
    const running: Running = {
      refreshStartedAt: refreshFirst ? new Date().toISOString() : null,
      refreshed: null,
      agentsStartedAt: null,
      started: null,
      error: null,
      regenerateBaseMap: rebuildMap,
      wholePr,
    };
    if (refreshFirst) {
      setPhase({ kind: 'running', ...running });
      await rebase.start(); // the effect below carries on once it has finished
    } else await startAgents(session.id, running, setPhase);
  }

  useEffect(() => {
    if (phase.kind !== 'running' || refreshStatus(phase) !== 'active' || rebase.busy) return;
    const local = session.kind === 'local';
    const state = session.rebase;
    if (!state || rebase.error !== null || state.status === 'failed') {
      const reason = rebase.error ?? state?.error ?? 'unknown error';
      setPhase({ ...phase, error: `${refreshLabel(local)} failed: ${reason}` });
      return;
    }
    if (state.status !== 'done' || !state.result) return;
    void rebase.dismiss(); // its per-agent re-run offer is what this re-run does
    const refreshed = refreshSummary(local, state.fromHead, state.result);
    void startAgents(session.id, { ...phase, refreshed }, setPhase);
  }, [phase, rebase, session]);

  return { phase, setPhase, run };
}

// Nothing else changes the phase meanwhile: the re-run can be dismissed only once it is over.
async function startAgents(
  sessionId: number,
  before: Running,
  setPhase: (p: Phase) => void,
): Promise<void> {
  const running = {
    ...before,
    kind: 'running' as const,
    agentsStartedAt: new Date().toISOString(),
  };
  setPhase(running);
  try {
    const started = await postJson<AgentRun[]>(`/api/sessions/${sessionId}/rerun-all`, {
      regenerateBaseMap: running.regenerateBaseMap,
      wholePr: running.wholePr,
    });
    setPhase({ ...running, started });
  } catch (e) {
    setPhase({ ...running, error: `Starting the agents failed: ${errorMessage(e)}` });
  }
}

// null: there is no refresh or rebase in this re-run.
function refreshStatus(r: Running): SessionStep['status'] | null {
  if (r.refreshStartedAt === null) return null;
  if (r.refreshed !== null) return 'done';
  return r.error === null ? 'active' : 'failed';
}

function agentsStatus(r: Running): SessionStep['status'] {
  if (r.agentsStartedAt === null) return 'pending';
  if (r.error !== null) return 'failed';
  return r.started ? 'done' : 'active';
}

function stepsOf(r: Running, local: boolean): SessionStep[] {
  const refresh = refreshStatus(r);
  const agents: SessionStep = {
    label: 'Starting agents',
    status: agentsStatus(r),
    startedAt: r.agentsStartedAt,
    finishedAt: null,
  };
  if (refresh === null) return [agents];
  const label = r.refreshed ?? refreshLabel(local);
  return [{ label, status: refresh, startedAt: r.refreshStartedAt, finishedAt: null }, agents];
}

const refreshLabel = (local: boolean) =>
  local ? 'Refreshing the working-tree snapshot' : 'Rebasing onto the new commits';

// The refresh step's label once it is done: where the session went, and what became of the drafts.
function refreshSummary(local: boolean, fromHead: string, r: RebaseResult): string {
  const refreshed = local ? 'Snapshot refreshed to' : 'Rebased onto';
  return local && r.toHead === fromHead
    ? 'No changes since the last snapshot'
    : `${refreshed} ${shortSha(r.toHead)}: ${r.reanchored} drafts re-anchored, ${r.flagged} flagged`;
}

interface EndedCount {
  ended: number;
  failed: number;
  total: number;
}

// A started run counts as ended once it (or a later run of the same agent) has ended.
function countEnded(started: AgentRun[], runs: AgentRun[]): EndedCount {
  const latest = started.map((s) => runs.find((r) => r.agentKey === s.agentKey && r.id >= s.id));
  const ended = latest.filter((r): r is AgentRun => !!r && !isActive(r));
  return {
    ended: ended.length,
    failed: ended.filter((r) => r.status === 'error').length,
    total: started.length,
  };
}

function Progress({
  steps,
  error,
  progress,
  over,
  onDismiss,
}: {
  steps: SessionStep[];
  error: string | null;
  progress: EndedCount | null; // null: the agents have not started
  over: boolean;
  onDismiss: () => void;
}): JSX.Element {
  return (
    <div role="status" aria-label="Re-run progress" className="rerun-progress">
      {!over && <Fox sprite={FOX_SHAKE} />}
      <ol className="steps">
        {steps.map((s, i) => (
          <Step key={i} step={s} />
        ))}
      </ol>
      {error !== null && <p role="alert">{error}</p>}
      {progress &&
        (over ? (
          <p>
            Re-run finished: {progress.total - progress.failed} done
            {progress.failed > 0 && `, ${progress.failed} failed`}
          </p>
        ) : (
          <>
            <progress max={progress.total} value={progress.ended} />
            <p className="card-sub">
              {progress.ended} of {progress.total} agents finished
            </p>
          </>
        ))}
      {over && (
        <button className="btn-subtle" onClick={onDismiss}>
          Dismiss
        </button>
      )}
    </div>
  );
}
