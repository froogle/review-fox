import { errorMessage } from '../../../shared/errors';
import type { AgentRunner } from '../../agents/runner';
import { CARTOGRAPHER } from '../../diagram/cartographer';
import type { Session } from '../../sessions/session';
import { FOLLOW_UP } from '../followUp';
import { type Agent, type Brief, BUILT_IN_AGENTS, type ReviewPlan } from '../plan';
import { runCartographer } from './cartographerRun';
import { runFollowUp } from './followUpRun';
import { runReviewer } from './reviewerRun';
import { type AgentRunsDeps, type RunControl, RunDriver } from './runDriver';
import type { SessionEvent } from './sessionEvent';
import {
  type AgentRun,
  anyRunActive,
  anyRunActiveAnywhere,
  latestRunIds,
  readRun,
  readTranscript,
  type StoredEntry,
} from './storedRuns';

export class ActiveRunError extends Error {}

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
    for (const fn of listeners) {
      try {
        fn(e);
      } catch (error) {
        console.error(`A session listener failed: ${errorMessage(error)}`);
      }
    }
  }

  private hasMapRun(sessionId: number): boolean {
    return this.latest(sessionId).some((run) => run.agentKey === CARTOGRAPHER.key);
  }

  private failStart(session: Session, error: string) {
    for (const agent of this.agentsToStart(session.id, BUILT_IN_AGENTS))
      if (agent.kind !== 'follow-up') this.insertRun(session, agent, this.deps.runner, { error });
  }

  private insertRun(
    session: Session,
    agent: Agent,
    runner: AgentRunner,
    { extraInstructions = null, error }: { extraInstructions?: string | null; error?: string },
  ): number {
    const at = this.deps.now().toISOString();
    const { lastInsertRowid } = this.deps.db
      .prepare(
        `INSERT INTO agent_runs (session_id, agent_key, agent_name, model, status, started_at, finished_at, error, extra_instructions, head_sha, provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        runner.provider ?? null,
      );
    const id = Number(lastInsertRowid);
    this.emitRun(id);
    return id;
  }

  isOpen(sessionId: number): boolean {
    return (
      this.deps.db
        .prepare<[number], { id: number }>(
          `SELECT id FROM sessions WHERE id = ? AND status = 'open'`,
        )
        .get(sessionId) !== undefined
    );
  }

  subscribe(sessionId: number, fn: (e: SessionEvent) => void): () => void {
    const set = this.listeners.get(sessionId) ?? new Set();
    this.listeners.set(sessionId, set);
    set.add(fn);
    return () => set.delete(fn);
  }

  closed(sessionId: number): void {
    this.emit(sessionId, { event: 'closed', data: null });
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

  start(
    plan: ReviewPlan,
    reviewer: Agent,
    {
      extraInstructions = null,
      regenerateBaseMap = false,
      runner = this.deps.runner,
    }: {
      extraInstructions?: string | null;
      regenerateBaseMap?: boolean;
      runner?: AgentRunner;
    } = {},
  ): AgentRun {
    const { db } = this.deps;
    const { session } = plan;
    const active = db
      .prepare<[number, string]>(
        `SELECT 1 FROM agent_runs WHERE session_id = ? AND agent_key = ? AND status IN ('queued', 'working')`,
      )
      .get(session.id, reviewer.key);
    if (active !== undefined) throw new ActiveRunError(`${reviewer.name} is already running`);

    const id = this.insertRun(session, reviewer, runner, { extraInstructions });
    const run = new RunDriver(this.control, id, session, this.sessionSignal(session.id), runner);
    void this.drive(run, plan, reviewer, { extraInstructions, regenerateBaseMap }).catch(
      (e: unknown) => failQuietly(run, e),
    );
    return this.existing(id);
  }

  agentsToStart(sessionId: number, agents: readonly Agent[]): Agent[] {
    const leaveMapOut = this.deps.mapOnRequest === true && !this.hasMapRun(sessionId);
    return leaveMapOut ? agents.filter((agent) => agent.kind !== 'cartographer') : [...agents];
  }

  startReview(plan: ReviewPlan, runner = this.deps.runner): AgentRun[] {
    const started = [];
    for (const agent of this.agentsToStart(plan.session.id, plan.agents)) {
      try {
        started.push(this.start(plan, agent, { runner }));
      } catch (e) {
        if (!(e instanceof ActiveRunError)) throw e;
      }
    }
    void this.startFollowUp(plan, runner);
    return started;
  }

  async reviewOnOpen(session: Session): Promise<void> {
    let plan: ReviewPlan;
    try {
      plan = await this.deps.planFor(session);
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
  async startFollowUp(plan: ReviewPlan, runner = this.deps.runner): Promise<void> {
    const signal = this.sessionSignal(plan.session.id);
    try {
      const check = await plan.pushback().catch(() => null);
      if (check === null || signal.aborted) return;
      if ('error' in check || check.threads.length > 0) this.start(plan, FOLLOW_UP, { runner });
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

function failQuietly(run: RunDriver, error: unknown) {
  try {
    run.fail(errorMessage(error));
  } catch (e) {
    console.error(`Could not save the failed run: ${errorMessage(e)}`);
  }
}
