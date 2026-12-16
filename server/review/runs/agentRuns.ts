import { errorMessage } from '../../../shared/errors';
import type { Session } from '../../sessions/session';
import { FOLLOW_UP } from '../followUp';
import { type Agent, type Brief, BUILT_IN_AGENTS, type ReviewPlan, reviewPlan } from '../plan';
import { runCartographer } from './cartographerRun';
import { runFollowUp } from './followUpRun';
import { runReviewer } from './reviewerRun';
import { type AgentRunsDeps, type RunControl, RunDriver } from './runDriver';
import {
  type AgentRun,
  anyRunActive,
  anyRunActiveAnywhere,
  latestRunIds,
  readRun,
  readTranscript,
  type SessionEvent,
  type StoredEntry,
} from './storedRuns';

export class ActiveRunError extends Error {}

// Starts agent runs, persists their progress in agent_runs/findings, and fans their events out
// to SSE subscribers. A RunDriver (runDriver.ts) drives each run; this class keeps what they
// share: the subscribers, and the signals that stop a session's runs or all of them.
export class AgentRuns {
  private readonly listeners = new Map<number, Set<(e: SessionEvent) => void>>();
  private readonly stop = new AbortController(); // aborted by stopAll
  private readonly sessionAborts = new Map<number, AbortController>(); // aborted by cancelSession
  private readonly control: RunControl;

  constructor(private readonly deps: AgentRunsDeps) {
    // Nothing survives a restart: any run still marked active was orphaned.
    deps.db
      .prepare(
        `UPDATE agent_runs SET status = 'error', error = 'Interrupted by a server restart'
         WHERE status IN ('queued', 'working')`,
      )
      .run();
    this.control = {
      deps,
      update: (id, sql, ...params) => this.update(id, sql, ...params),
      emit: (sessionId, e) => this.emit(sessionId, e),
    };
  }

  // A run this class just wrote or read the id of: missing only if the database lost it.
  private existing(id: number): AgentRun {
    const run = this.get(id);
    if (!run) throw new Error(`Agent run ${id} not found`);
    return run;
  }

  private update(id: number, sql: string, ...params: unknown[]) {
    if (this.stop.signal.aborted) return;
    this.deps.db.prepare(`UPDATE agent_runs SET ${sql} WHERE id = ?`).run(...params, id);
    this.emitRun(id);
  }

  private async drive(
    run: RunDriver,
    plan: ReviewPlan,
    agent: Agent,
    options: { extraInstructions: string | null; regenerateBaseMap: boolean },
  ) {
    const driveWith = async <B extends Brief<unknown>>(
      makeBrief: () => Promise<B>,
      runAgent: (brief: B) => Promise<void>,
    ) => {
      const brief = await run.prepare(makeBrief, options.extraInstructions);
      if (brief) await runAgent(brief);
    };
    switch (agent.kind) {
      case 'reviewer': {
        return driveWith(
          () => plan.brief(agent),
          (brief) => runReviewer(run, brief),
        );
      }
      case 'cartographer': {
        return driveWith(
          () => plan.brief(agent),
          (brief) => runCartographer(run, agent, brief, options.regenerateBaseMap),
        );
      }
      case 'follow-up': {
        return driveWith(
          () => plan.brief(agent),
          (brief) => runFollowUp(run, brief),
        );
      }
    }
  }

  private emitRun(id: number) {
    const run = this.existing(id);
    this.emit(run.sessionId, { event: 'run', data: run });
  }

  private emit(sessionId: number, e: SessionEvent) {
    const listeners = this.listeners.get(sessionId) ?? [];
    for (const fn of listeners) fn(e);
  }

  // Read from the database, not sessionSignal: a session closed before the signal was first asked
  // for has no aborted signal to show it.
  private isOpen(sessionId: number): boolean {
    return (
      this.deps.db
        .prepare<[number], { id: number }>(
          `SELECT id FROM sessions WHERE id = ? AND status = 'open'`,
        )
        .get(sessionId) !== undefined
    );
  }

  // A run per built-in agent (but the follow-up), ended with `error`.
  private failStart(session: Session, error: string) {
    for (const agent of BUILT_IN_AGENTS)
      if (agent.kind !== 'follow-up') this.insertRun(session, agent, { error });
  }

  // A new run of the agent at the session's head: queued, or with `error` already ended. Emitted.
  private insertRun(
    session: Session,
    agent: Agent,
    { extraInstructions = null, error }: { extraInstructions?: string | null; error?: string },
  ): number {
    // The default model until the driver has read the repo config.
    const at = this.deps.now().toISOString();
    const { lastInsertRowid } = this.deps.db
      .prepare(
        `INSERT INTO agent_runs (session_id, agent_key, agent_name, model, status, started_at, finished_at, error, extra_instructions, head_sha) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        agent.key,
        agent.name,
        agent.model,
        error === undefined ? 'queued' : 'error',
        at,
        error === undefined ? null : at,
        error ?? null,
        extraInstructions,
        session.headSha,
      );
    const id = Number(lastInsertRowid);
    this.emitRun(id);
    return id;
  }

  subscribe(sessionId: number, fn: (e: SessionEvent) => void): () => void {
    const set = this.listeners.get(sessionId) ?? new Set();
    this.listeners.set(sessionId, set);
    set.add(fn);
    return () => set.delete(fn);
  }

  // Latest run per agent, in agent-key order of first run.
  latest(sessionId: number): AgentRun[] {
    return latestRunIds(this.deps.db, sessionId).map((id) => this.existing(id));
  }

  // Whether any of the session's agents is queued or working (spec §10: post only once every
  // agent has finished or errored).
  running(sessionId: number): boolean {
    return anyRunActive(this.deps.db, sessionId);
  }

  // Whether any session's agents are queued or working (an update waits for them).
  anyRunning(): boolean {
    return anyRunActiveAnywhere(this.deps.db);
  }

  get(id: number): AgentRun | undefined {
    return readRun(this.deps.db, id, this.deps.names);
  }

  // The stored transcript of one of this session's runs; undefined for an unknown run.
  transcript(sessionId: number, runId: number): StoredEntry[] | undefined {
    return readTranscript(this.deps.db, sessionId, runId);
  }

  // Starts one of the plan's agents on its session; runs started from one plan share its context.
  // Throws ActiveRunError if this agent is already queued or working in the session.
  // `extraInstructions`: the user's text for a re-run. `regenerateBaseMap` (Cartographer only):
  // build a fresh base map even if a cached one is reusable.
  start(
    plan: ReviewPlan,
    reviewer: Agent,
    {
      extraInstructions = null,
      regenerateBaseMap = false,
    }: { extraInstructions?: string | null; regenerateBaseMap?: boolean } = {},
  ): AgentRun {
    const { db } = this.deps;
    const { session } = plan;
    const active = db
      .prepare<[number, string]>(
        `SELECT 1 FROM agent_runs WHERE session_id = ? AND agent_key = ? AND status IN ('queued', 'working')`,
      )
      .get(session.id, reviewer.key);
    if (active !== undefined) throw new ActiveRunError(`${reviewer.name} is already running`);

    const id = this.insertRun(session, reviewer, { extraInstructions });
    const run = new RunDriver(this.control, id, session, this.sessionSignal(session.id));
    void this.drive(run, plan, reviewer, { extraInstructions, regenerateBaseMap });
    return this.existing(id);
  }

  // A session's review: starts every agent of the plan that isn't already running, then the
  // follow-up agent if there's pushback (#23).
  startReview(plan: ReviewPlan): AgentRun[] {
    const started = [];
    for (const agent of plan.agents) {
      try {
        started.push(this.start(plan, agent));
      } catch (e) {
        if (!(e instanceof ActiveRunError)) throw e;
      }
    }
    void this.startFollowUp(plan);
    return started;
  }

  // Starts the review of a session that has just opened (#75). When its plan can't be made, every
  // built-in agent's card shows why, with Retry. Nothing if the session was closed meanwhile.
  // Never rejects.
  async reviewOnOpen(session: Session): Promise<void> {
    let plan: ReviewPlan;
    try {
      plan = await reviewPlan(this.deps, session);
    } catch (e) {
      if (this.isOpen(session.id))
        this.failStart(session, `Could not start the review: ${errorMessage(e)}`);
      return;
    }
    if (this.isOpen(session.id)) this.startReview(plan);
  }

  // After a Run review has started its agents: starts the follow-up agent (#23) once the plan's
  // context is gathered, if any thread has pushback, or as a failed run saying why the threads
  // couldn't be checked. Nothing when the session is closed or the server stops meanwhile, or when
  // the context itself fails (the other agents' runs report that). Never rejects.
  async startFollowUp(plan: ReviewPlan): Promise<void> {
    const signal = this.sessionSignal(plan.session.id);
    try {
      const check = await plan.pushback().catch(() => null);
      if (check === null || signal.aborted) return;
      if ('error' in check || check.threads.length > 0) this.start(plan, FOLLOW_UP);
    } catch (e) {
      if (e instanceof ActiveRunError || signal.aborted) return;
      console.error(`Could not start the follow-up agent: ${errorMessage(e)}`);
    }
  }

  // Aborts when the session is closed or the server stops. For the session's agent runs, and for
  // agents a request waits on (consolidation, explain, expand).
  sessionSignal(sessionId: number): AbortSignal {
    const session = this.sessionAborts.get(sessionId) ?? new AbortController();
    this.sessionAborts.set(sessionId, session);
    return AbortSignal.any([session.signal, this.stop.signal]);
  }

  // Cancels everything (server shutdown). Rows are left as they are and swept on next start.
  stopAll(): void {
    this.stop.abort();
  }

  // Cancels the session's queued/working runs (closing it): each ends as an error at once,
  // its agent is killed, and the run writes nothing more. The rows are written before the abort.
  cancelSession(sessionId: number): void {
    const { db, now } = this.deps;
    const ids = db
      .prepare<[number], { id: number }>(
        `SELECT id FROM agent_runs WHERE session_id = ? AND status IN ('queued', 'working')`,
      )
      .all(sessionId);
    for (const { id } of ids) {
      this.update(
        id,
        `status = 'error', error = 'Cancelled: the session was closed', finished_at = ?`,
        now().toISOString(),
      );
    }
    this.sessionAborts.get(sessionId)?.abort();
    this.sessionAborts.delete(sessionId);
  }
}
