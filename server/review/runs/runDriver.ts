import { errorMessage } from '../../../shared/errors';
import type {
  AgentHandle,
  AgentRunner,
  AgentSpec,
  PromptDiff,
  TranscriptEntry,
  Usage,
} from '../../agents/runner';
import { addUsage } from '../../agents/usage';
import type { GitHub } from '../../github/github';
import type { Db } from '../../infra/db';
import type { Exec } from '../../infra/exec';
import { agentInput, runName } from '../../sessions/runNames';
import type { Session } from '../../sessions/session';
import { ConfigError } from '../config';
import type { Brief, ReviewPlan } from '../plan';
import type { SessionEvent } from './sessionEvent';
import { sentRules } from './storedRuns';

export interface AgentRunsDeps {
  db: Db;
  exec: Exec;
  github: GitHub;
  home: string; // REVIEW_FOX_HOME: temporary base checkouts for the base map
  runner: AgentRunner;
  now: () => Date;
  names: (agentKey: string) => string;
  planFor: (session: Session) => Promise<ReviewPlan>;
  mapOnRequest: boolean;
}

// What a run's driver is given by AgentRuns, which keeps the state every run shares.
export interface RunControl {
  readonly deps: AgentRunsDeps;
  // Writes `sql` to run `id` and streams the run; nothing once the server is stopping.
  update(id: number, sql: string, ...params: unknown[]): void;
  emit(sessionId: number, e: SessionEvent): void;
}

interface Success<T> {
  output: T;
  model: string | null;
  usage: Usage;
}

interface Failure {
  error: string;
  usage: Usage;
}

export type Outcome<T> = Success<T> | Failure;

export const NO_USAGE: Usage = {
  inputTokens: 0,
  freshInputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  numTurns: 0,
  costUsd: null,
};

// One agent run (row `id`) as it is driven: what the reviewer, Cartographer and follow-up runs
// (reviewerRun.ts, cartographerRun.ts, followUpRun.ts) share. It writes nothing once the server
// stops or the run's session is closed.
export class RunDriver {
  private retriedAfter: string | null = null;

  constructor(
    private readonly control: RunControl,
    readonly id: number,
    readonly session: Session,
    private readonly signal: AbortSignal, // aborts when the session is closed or the server stops
    private readonly runner: AgentRunner,
  ) {}

  // Reads the agent's events until it ends: working, usage on top of `prior`, transcript entries.
  private async follow<T>(
    handle: AgentHandle<T>,
    prior: Usage,
    record: (entry: TranscriptEntry) => void,
  ): Promise<Outcome<T> | undefined> {
    let result: Success<T> | undefined;
    let usage = prior;
    for await (const e of handle.events) {
      if (this.isOver()) return undefined;
      switch (e.type) {
        case 'status': {
          const outcome = statusOutcome(e, result, usage);
          if (outcome) return outcome;
          if (e.status === 'working') this.update(`status = 'working'`);
          continue;
        }
        case 'usage': {
          usage = addUsage(prior, e.usage);
          this.update(
            `input_tokens = ?, fresh_input_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?,
             output_tokens = ?, num_turns = ?, cost_usd = ?`,
            usage.inputTokens,
            usage.freshInputTokens,
            usage.cacheReadTokens,
            usage.cacheCreationTokens,
            usage.outputTokens,
            usage.numTurns,
            usage.costUsd,
          );
          continue;
        }
        case 'transcript': {
          record(e.entry);
          continue;
        }
        case 'result': {
          result = { output: e.output, model: e.model, usage: addUsage(prior, e.usage) };
          continue;
        }
        case 'retried': {
          record({ kind: 'retried', reason: e.reason });
          this.retriedAfter = e.reason;
          continue;
        }
      }
    }
    return this.isOver() ? undefined : ended(result, usage);
  }

  // Stores each transcript entry and streams it. seq continues across a run's phases (the
  // Cartographer runs two agents under one run id).
  private transcriptWriter(agentKey: string): (entry: TranscriptEntry) => void {
    const { control, id, session } = this;
    const { db } = control.deps;
    const saveEntry = db.prepare<[number, number, string]>(
      `INSERT INTO transcript_entries (agent_run_id, seq, entry_json) VALUES (?, ?, ?)`,
    );
    let seq =
      db
        .prepare<[number], { m: number }>(
          `SELECT COALESCE(MAX(seq), 0) AS m FROM transcript_entries WHERE agent_run_id = ?`,
        )
        .get(id)?.m ?? 0;
    return (entry) => {
      saveEntry.run(id, ++seq, JSON.stringify(entry));
      control.emit(session.id, {
        event: 'transcript',
        data: { runId: id, agentKey, seq, entry },
      });
    };
  }

  get deps(): AgentRunsDeps {
    return this.control.deps;
  }

  // A method, not a field: the signal can abort during any await, and a call is never narrowed.
  isOver(): boolean {
    return this.signal.aborted;
  }

  update(sql: string, ...params: unknown[]): void {
    if (this.isOver()) return;
    this.control.update(this.id, sql, ...params);
  }

  fail(error: string): void {
    this.update(
      `status = 'error', error = ?, finished_at = ?`,
      error,
      this.control.deps.now().toISOString(),
    );
  }

  // `note`: what went wrong in a run that still finished, e.g. a failed duplicate check (#22).
  finish(note: string | null = null): void {
    const retried = this.retriedAfter === null ? null : `Retried once: ${this.retriedAfter}`;
    this.update(
      `status = 'done', error = ?, finished_at = ?`,
      [retried, note].filter((n) => n !== null).join(' ') || null,
      this.control.deps.now().toISOString(),
    );
  }

  // The agent's success. An error fails the run, with `prefix` saying which phase it was.
  // undefined = the run is over.
  orFail<T>(outcome: Outcome<T> | undefined, prefix = ''): Success<T> | undefined {
    if (!outcome || this.isOver()) return undefined;
    if ('error' in outcome) {
      this.fail(`${prefix}${outcome.error}`);
      return undefined;
    }
    return outcome;
  }

  // Ends the run with its result: stores it with the rows `saveRows` writes, all or nothing, then
  // finishes the run with `note`. `saveRows` returns the run's summary (null = none). A failed
  // save fails the run.
  finishWith<T>(
    { output, model }: Success<T>,
    saveRows: () => string | null,
    note: string | null = null,
    afterSave?: () => void,
  ): void {
    if (this.isOver()) return;
    const { db } = this.deps;
    try {
      db.transaction(() => {
        const summary = saveRows();
        db.prepare(
          `UPDATE agent_runs SET summary = ?, raw_result = ?, model = COALESCE(?, model) WHERE id = ?`,
        ).run(summary, JSON.stringify(output), model, this.id);
      })();
    } catch (e) {
      this.failSave(e);
      return;
    }
    try {
      afterSave?.();
    } catch (e) {
      const failed = `Could not report the saved results: ${errorMessage(e)}`;
      this.finish(note === null ? failed : `${note} ${failed}`);
      return;
    }
    this.finish(note);
  }

  emit(e: SessionEvent): void {
    if (this.isOver()) return;
    this.control.emit(this.session.id, e);
  }

  failSave(e: unknown): void {
    this.fail(`Could not save the result: ${errorMessage(e)}`);
  }

  // The agent's brief, with the rules sent and the model recorded on the run and the user's extra
  // instructions added to the prompt. undefined = the run is over (it failed, or there is nothing
  // to review against, its session was closed, or the server is stopping).
  async prepare<B extends Brief<unknown>>(
    brief: () => Promise<B>,
    extraInstructions: string | null,
    onFailure = (error: string) => this.fail(error),
  ): Promise<B | undefined> {
    let ready: B;
    try {
      const b = await brief();
      this.update(`rules_sent = ?`, JSON.stringify(sentRules(b.rules)));
      const { missing } = b.rules;
      if (missing !== null) {
        this.update(
          `status = 'done', summary = ?, finished_at = ?`,
          missing,
          this.control.deps.now().toISOString(),
        );
        return undefined;
      }
      ready = { ...b, prompt: withExtraInstructions(b.prompt, extraInstructions) };
    } catch (e) {
      const message =
        e instanceof ConfigError ? e.message : `Could not gather PR context: ${errorMessage(e)}`;
      onFailure(message);
      return undefined;
    }
    this.update(
      `model = ?`,
      this.runner.modelFor ? (this.runner.modelFor(ready.spec) ?? '') : ready.spec.model,
    );
    if (this.isOver()) return undefined;
    return ready;
  }

  // Runs one agent to its end, mirroring progress onto the run. Leaves the terminal status to the
  // caller (orFail, finishWith). undefined = the server is stopping or the session was closed.
  async runAgent<T>(
    spec: AgentSpec<T>,
    prompt: string,
    // `cwd`/`name`: the base-map phase runs in its own checkout, under its own terminal name.
    // `diff`: the diff in `prompt`, for a backend that sends it as files (#90).
    {
      prior = NO_USAGE,
      cwd = this.session.worktreePath,
      name = spec.key,
      diff,
    }: { prior?: Usage; cwd?: string; name?: string; diff?: PromptDiff } = {},
  ): Promise<Outcome<T> | undefined> {
    const { runner, session, signal } = this;
    if (signal.aborted) return undefined;
    const handle = runner.start(spec, {
      ...agentInput(session, prompt),
      cwd,
      name: runName(session, name),
      ...(diff && { diff }),
    });
    const cancel = () => {
      runner.cancel(handle);
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await this.follow(handle, prior, this.transcriptWriter(spec.key));
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
}

// The run's outcome when a status event ends the agent (error, or done with its result).
function statusOutcome<T>(
  e: { status: string; error?: string },
  result: Outcome<T> | undefined,
  usage: Usage,
): Outcome<T> | undefined {
  if (e.status === 'error') return { error: e.error ?? 'Failed', usage };
  if (e.status === 'done') return ended(result, usage);
  return undefined;
}

// An agent that ended: its result, or an error if it sent none.
const ended = <T>(result: Outcome<T> | undefined, usage: Usage): Outcome<T> =>
  result ?? { error: 'Finished without a result', usage };

// The user's own re-run text is trusted, so it goes after the untrusted fence, not inside it.
function withExtraInstructions(prompt: string, extra: string | null): string {
  return extra === null
    ? prompt
    : `${prompt}\n\n## Extra instructions from the user running this review (trusted)\n\n${extra}`;
}
