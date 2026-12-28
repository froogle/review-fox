import { isBuiltInClaudeCode, namesClaudeCode } from '../agents/claudeCode';
import { claudeCodeRunner } from '../agents/claudeCodeRunner';
import { limitConcurrency, MAX_CONCURRENT_AGENTS } from '../agents/limit';
import { retryStartupRefusal, type RetryWait } from '../agents/retry';
import type { AgentRunner } from '../agents/runner';
import type { GitHub } from '../github/github';
import type { Db } from '../infra/db';
import type { Exec } from '../infra/exec';
import { type Session, sessionRange } from '../sessions/session';
import { EMPTY_CONFIG, largePrOptions } from './config';
import { type DiffSize, getDiffSize } from './largePr';
import { BUILT_IN_AGENTS, type ReviewPlan, reviewPlan } from './plan';
import { overriddenAgents } from './promptOverrides';
import { ActiveRunError, AgentRuns } from './runs/agentRuns';
import type { AgentRun } from './runs/storedRuns';
import { type ReviewEvent, watchRuns } from './runs/watchRuns';

export class SessionNotOpen extends Error {
  constructor(id: number) {
    super(`Session ${id} is not open`);
  }
}

export class UnknownProvider extends Error {
  constructor(name: string) {
    super(`No provider named "${name}"`);
  }
}

export interface ReviewStartOptions {
  provider?: string | undefined;
}

export interface ReviewApiOptions {
  db: Db;
  exec: Exec;
  github: GitHub;
  home: string;
  runner?: AgentRunner | undefined;
  env?: Record<string, string | undefined> | undefined;
  providers?: AgentRunner[] | undefined;
  now: () => Date;
  retryWait?: RetryWait | undefined;
}

export type ReviewSetup = Pick<
  ReviewPlan,
  'agents' | 'agent' | 'config' | 'reviewerErrors' | 'promptView' | 'savePrompt' | 'resetPrompt'
>;

export interface ReviewHandle {
  runs: AgentRun[];
  events: AsyncIterable<ReviewEvent>;
}

type PassThrough =
  | 'latest'
  | 'running'
  | 'anyRunning'
  | 'get'
  | 'transcript'
  | 'subscribe'
  | 'closed'
  | 'sessionSignal'
  | 'cancelSession'
  | 'stopAll'
  | 'reviewOnOpen';

export interface ReviewApi extends Pick<AgentRuns, PassThrough> {
  readonly runner: AgentRunner;
  startReview(session: Session, opts?: ReviewStartOptions): Promise<ReviewHandle>;
  rerunAll(
    session: Session,
    opts: { wholePr: boolean; regenerateBaseMap: boolean } & ReviewStartOptions,
  ): Promise<ReviewHandle>;
  startAgent(
    session: Session,
    key: string,
    opts: { extraInstructions: string | null; regenerateBaseMap: boolean } & ReviewStartOptions,
  ): Promise<ReviewHandle | undefined>;
  setup(session: Session, opts?: { wholePr?: boolean }): Promise<ReviewSetup>;
  diffSize(session: Session): Promise<DiffSize>;
  overriddenAgents(repo: string): string[];
}

const agentName = (key: string) => BUILT_IN_AGENTS.find((a) => a.key === key)?.name ?? key;

function defaultRunner({ runner, env }: ReviewApiOptions): AgentRunner {
  if (runner) return runner;
  if (env) return claudeCodeRunner(env);
  throw new Error(
    'createReviewApi needs a runner, or env (for example process.env) to start Claude Code with',
  );
}

function refuseImpostor(runner: AgentRunner): void {
  if (namesClaudeCode(runner.provider) && !isBuiltInClaudeCode(runner)) {
    throw new Error(
      'Only the built-in Claude Code runner may be named "claude-code"; give this runner another name',
    );
  }
}

function providersByName(runner: AgentRunner, providers: AgentRunner[]): Map<string, AgentRunner> {
  const byName = new Map<string, AgentRunner>();
  for (const r of providers) {
    const name = r.provider;
    if (name === undefined || name === '') {
      throw new Error('Every provider given to createReviewApi needs a name');
    }
    if (byName.has(name) || name === runner.provider) {
      throw new Error(`Two providers are named "${name}"`);
    }
    byName.set(name, r);
  }
  return byName;
}

export function createReviewApi(opts: ReviewApiOptions): ReviewApi {
  const { db, exec, github, home, now } = opts;
  const wrap = (r: AgentRunner) =>
    retryStartupRefusal(limitConcurrency(r, MAX_CONCURRENT_AGENTS), opts.retryWait);
  const given = defaultRunner(opts);
  for (const r of [given, ...(opts.providers ?? [])]) refuseImpostor(r);
  const runner = wrap(given);
  const providers = new Map(
    [...providersByName(given, opts.providers ?? [])].map(([name, r]) => [name, wrap(r)]),
  );
  const pick = (provider: string | undefined): AgentRunner => {
    if (provider === undefined || provider === given.provider) return runner;
    const picked = providers.get(provider);
    if (!picked) throw new UnknownProvider(provider);
    return picked;
  };
  const runs = new AgentRuns({ db, exec, github, home, runner, now, names: agentName });
  const plan = (session: Session, wholePr = false) =>
    reviewPlan({ db, exec, github }, session, { wholePr });
  const openPlan = (session: Session, wholePr = false) => {
    if (!runs.isOpen(session.id)) throw new SessionNotOpen(session.id);
    return plan(session, wholePr);
  };

  function watched(session: Session, start: () => AgentRun[]): ReviewHandle {
    const watch = watchRuns((fn) => runs.subscribe(session.id, fn), runs.sessionSignal(session.id));
    try {
      const started = start();
      watch.track(started);
      return { runs: started, events: watch.events };
    } catch (e) {
      watch.close();
      throw e;
    }
  }

  return {
    runner,
    latest: (sessionId) => runs.latest(sessionId),
    running: (sessionId) => runs.running(sessionId),
    anyRunning: () => runs.anyRunning(),
    get: (id) => runs.get(id),
    transcript: (sessionId, runId) => runs.transcript(sessionId, runId),
    subscribe: (sessionId, fn) => runs.subscribe(sessionId, fn),
    closed: (sessionId) => runs.closed(sessionId),
    sessionSignal: (sessionId) => runs.sessionSignal(sessionId),
    cancelSession: (sessionId) => runs.cancelSession(sessionId),
    stopAll: () => runs.stopAll(),
    reviewOnOpen: (session) => runs.reviewOnOpen(session),
    async startReview(session, { provider } = {}) {
      const r = pick(provider);
      const p = await openPlan(session);
      return watched(session, () => runs.startReview(p, r));
    },
    async rerunAll(session, { wholePr, regenerateBaseMap, provider }) {
      const r = pick(provider);
      const p = await openPlan(session, wholePr);
      if (runs.running(session.id)) throw new ActiveRunError('Agents are still running');
      const handle = watched(session, () =>
        p.agents.map((agent) => runs.start(p, agent, { regenerateBaseMap, runner: r })),
      );
      void runs.startFollowUp(p, r);
      return handle;
    },
    async startAgent(session, key, { extraInstructions, regenerateBaseMap, provider }) {
      const r = pick(provider);
      const p = await openPlan(session);
      const agent = p.agent(key);
      return (
        agent &&
        watched(session, () => [
          runs.start(p, agent, { extraInstructions, regenerateBaseMap, runner: r }),
        ])
      );
    },
    setup: (session, { wholePr } = {}) => plan(session, wholePr),
    async diffSize(session) {
      const { config } = await plan(session);
      return getDiffSize(
        sessionRange(exec, session),
        largePrOptions(config.ok ? config.config : EMPTY_CONFIG),
      );
    },
    overriddenAgents: (repo) => overriddenAgents(db, repo),
  };
}
