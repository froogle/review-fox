import { resolve } from 'node:path';

import { limitConcurrency, MAX_CONCURRENT_AGENTS } from '../agents/limit';
import { retryStartupRefusal, type RetryWait } from '../agents/retry';
import type { AgentRunner } from '../agents/runner';
import type { Diagram } from '../diagram/diagram';
import { type DiagramLayout, getSessionDiagram } from '../diagram/sessionDiagram';
import { ensureRepo, findRepo, type GitHub } from '../github/github';
import type { Db } from '../infra/db';
import type { Exec } from '../infra/exec';
import { parsePrRef } from '../sessions/prSessions';
import { type Session, sessionRange } from '../sessions/session';
import { SessionStore } from '../sessions/sessionStore';
import { EMPTY_CONFIG, largePrOptions } from './config';
import { type DiffSize, getDiffSize } from './largePr';
import { BUILT_IN_AGENTS, type ReviewPlan, reviewPlan } from './plan';
import { overriddenAgents } from './promptOverrides';
import { ActiveRunError, AgentRuns } from './runs/agentRuns';
import type { AgentRun } from './runs/storedRuns';
import { type ReviewEvent, watchRuns } from './runs/watchRuns';
import type { ChooseReviewers, ChooseRules } from './sources';

export class SessionNotOpen extends Error {
  constructor(id: number) {
    super(`Session ${id} is not open`);
  }
}

export class NotARepo extends Error {
  constructor(path: string, options?: ErrorOptions) {
    super(`Not a git repository: ${path}`, options);
  }
}

export interface OpenSessionInput {
  repo: string;
  pr: string | number;
}

export interface OpeningSession {
  session: Session;
  done: Promise<Session>;
}

export interface ReviewApiOptions {
  db: Db;
  exec: Exec;
  github: GitHub;
  home: string;
  runner: AgentRunner;
  now: () => Date;
  retryWait?: RetryWait | undefined;
  reviewers?: ChooseReviewers;
  rules?: ChooseRules;
}

export type ReviewSetup = Pick<
  ReviewPlan,
  'agents' | 'agent' | 'config' | 'reviewerErrors' | 'promptView' | 'savePrompt' | 'resetPrompt'
>;

export interface SessionMapView {
  graph: Diagram;
  layout: DiagramLayout;
  stale: boolean;
}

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
  startReview(session: Session): Promise<ReviewHandle>;
  rerunAll(
    session: Session,
    opts: { wholePr: boolean; regenerateBaseMap: boolean },
  ): Promise<ReviewHandle>;
  startAgent(
    session: Session,
    key: string,
    opts: { extraInstructions: string | null; regenerateBaseMap: boolean },
  ): Promise<ReviewHandle | undefined>;
  setup(session: Session, opts?: { wholePr?: boolean }): Promise<ReviewSetup>;
  diffSize(session: Session): Promise<DiffSize>;
  overriddenAgents(repo: string): string[];
  sessionMap(session: Session): SessionMapView | null;
  openSession(input: OpenSessionInput): Promise<OpeningSession>;
  closeSession(id: number): Promise<Session | undefined>;
}

async function topLevel(exec: Exec, path: string): Promise<string> {
  try {
    return (await exec('git', ['rev-parse', '--show-toplevel'], { cwd: path })).stdout.trim();
  } catch (cause) {
    throw new NotARepo(path, { cause });
  }
}

const agentName = (key: string) => BUILT_IN_AGENTS.find((a) => a.key === key)?.name ?? key;

export function createReviewApi(opts: ReviewApiOptions): ReviewApi {
  return createReviewServer({ ...opts, reviewOnOpen: false }).reviews;
}

export function createReviewServer(opts: ReviewApiOptions & { reviewOnOpen: boolean }): {
  reviews: ReviewApi;
  sessions: SessionStore;
} {
  const { db, exec, github, home, now, reviewers, rules } = opts;
  const sources = { ...(reviewers && { reviewers }), ...(rules && { rules }) };
  const runner = retryStartupRefusal(
    limitConcurrency(opts.runner, MAX_CONCURRENT_AGENTS),
    opts.retryWait,
  );
  const runs = new AgentRuns({
    db,
    exec,
    github,
    home,
    runner,
    now,
    names: agentName,
    planFor: (session) => plan(session),
  });
  const plan = (session: Session, wholePr = false) =>
    reviewPlan({ db, exec, github }, session, { wholePr, ...sources });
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

  const sessions = new SessionStore({
    db,
    exec,
    github,
    home,
    now,
    agents: runs,
    reviewOnOpen: opts.reviewOnOpen,
  });

  const reviews: ReviewApi = {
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
    async startReview(session) {
      const p = await openPlan(session);
      return watched(session, () => runs.startReview(p));
    },
    async rerunAll(session, { wholePr, regenerateBaseMap }) {
      const p = await openPlan(session, wholePr);
      if (runs.running(session.id)) throw new ActiveRunError('Agents are still running');
      const handle = watched(session, () =>
        p.agents.map((agent) => runs.start(p, agent, { regenerateBaseMap })),
      );
      void runs.startFollowUp(p);
      return handle;
    },
    async startAgent(session, key, runOpts) {
      const p = await openPlan(session);
      const agent = p.agent(key);
      return agent && watched(session, () => [runs.start(p, agent, runOpts)]);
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
    sessionMap(session) {
      const map = getSessionDiagram(db, session.id);
      return map ? { graph: map.graph, layout: map.layout, stale: map.stale } : null;
    },
    async openSession({ repo, pr }) {
      await sessions.recover();
      const row =
        findRepo(db, resolve(repo)) ?? ensureRepo(db, await topLevel(exec, resolve(repo)));
      const session = await sessions.create(row, {
        kind: 'pr',
        prNumber: parsePrRef(pr, await github.slug(row)),
      });
      return {
        session,
        done: sessions.opened(session.id).then(
          (s) =>
            s ?? {
              ...session,
              status: 'failed',
              error: 'The session could not be read once opening ended',
            },
        ),
      };
    },
    async closeSession(id) {
      const closed = await sessions.close(id);
      if (closed) runs.closed(id);
      return closed;
    },
  };
  return { reviews, sessions };
}
