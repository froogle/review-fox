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
import { AgentRuns } from './runs/agentRuns';
import type { AgentRun } from './runs/storedRuns';

export interface ReviewApiOptions {
  db: Db;
  exec: Exec;
  github: GitHub;
  home: string;
  runner: AgentRunner;
  now: () => Date;
  retryWait?: RetryWait | undefined;
}

export type ReviewSetup = Pick<
  ReviewPlan,
  'agents' | 'agent' | 'config' | 'reviewerErrors' | 'promptView' | 'savePrompt' | 'resetPrompt'
>;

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
  startReview(session: Session): Promise<AgentRun[]>;
  rerunAll(
    session: Session,
    opts: { wholePr: boolean; regenerateBaseMap: boolean },
  ): Promise<AgentRun[]>;
  startAgent(
    session: Session,
    key: string,
    opts: { extraInstructions: string | null; regenerateBaseMap: boolean },
  ): Promise<AgentRun | undefined>;
  setup(session: Session, opts?: { wholePr?: boolean }): Promise<ReviewSetup>;
  diffSize(session: Session): Promise<DiffSize>;
  overriddenAgents(repo: string): string[];
}

const agentName = (key: string) => BUILT_IN_AGENTS.find((a) => a.key === key)?.name ?? key;

export function createReviewApi(opts: ReviewApiOptions): ReviewApi {
  const { db, exec, github, home, now } = opts;
  const runner = retryStartupRefusal(
    limitConcurrency(opts.runner, MAX_CONCURRENT_AGENTS),
    opts.retryWait,
  );
  const runs = new AgentRuns({ db, exec, github, home, runner, now, names: agentName });
  const plan = (session: Session, wholePr = false) =>
    reviewPlan({ db, exec, github }, session, { wholePr });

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
    startReview: async (session) => runs.startReview(await plan(session)),
    async rerunAll(session, { wholePr, regenerateBaseMap }) {
      const p = await plan(session, wholePr);
      const started = p.agents.map((agent) => runs.start(p, agent, { regenerateBaseMap }));
      void runs.startFollowUp(p);
      return started;
    },
    async startAgent(session, key, runOpts) {
      const p = await plan(session);
      const agent = p.agent(key);
      return agent && runs.start(p, agent, runOpts);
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
