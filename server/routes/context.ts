import type { ServerResponse } from 'node:http';

import type { FastifyReply, FastifyRequest } from 'fastify';

import { errorMessage } from '../../shared/errors';
import type { AgentTerminals } from '../agents/openTerminal';
import type { AgentRunner } from '../agents/runner';
import { findRepo, type GitHub, type RepoRow } from '../github/github';
import type { Db } from '../infra/db';
import type { Exec } from '../infra/exec';
import type { AgentRuns } from '../review/runs/agentRuns';
import type { Session } from '../sessions/session';
import { getSession, type SessionStore } from '../sessions/sessionStore';

// What every route module gets from the composition root (app.ts `buildApp`), built once per app.
export interface RouteContext {
  db: Db;
  exec: Exec;
  github: GitHub;
  now: () => Date;
  // Every agent (reviewers, Cartographer, consolidation, explain, expand) starts through this
  // runner: it holds the shared concurrency cap.
  runner: AgentRunner;
  agentRuns: AgentRuns;
  sessions: SessionStore;
  roots: string[]; // default scan roots (REVIEW_FOX_ROOTS); roots saved in settings win
  appDir: string; // the review-fox checkout this server runs from
  terminals: AgentTerminals | undefined; // only with the hc backend: "Open in terminal"
  runnerFallback: string | null; // why the CLI backend runs instead of the default hc
  // Closers of the open SSE streams, ended before the HTTP server closes.
  openStreams: Set<() => void>;
}

export const idParam = { params: { type: 'object', properties: { id: { type: 'integer' } } } };

// A session's agent, by its key.
export const agentParams = {
  params: { type: 'object', properties: { id: { type: 'integer' }, key: { type: 'string' } } },
};

// A diagram node, or a GitHub review thread by its node id.
export const nodeParams = {
  params: { type: 'object', properties: { id: { type: 'integer' }, nodeId: { type: 'string' } } },
};

// preHandler for the GitHub-only routes (`:id` = a session): a local session has no PR to
// fetch, rebase onto or post to.
export const prOnly =
  (db: Db) =>
  async (
    req: FastifyRequest<{ Params: { id: number } }>,
    reply: FastifyReply,
  ): Promise<FastifyReply | undefined> => {
    const session = await getSession(db, req.params.id);
    if (session?.kind === 'local')
      return reply.code(400).send({ error: 'Not available when reviewing local changes' });
  };

export const openSession = async (db: Db, id: number): Promise<Session | undefined> => {
  const s = await getSession(db, id);
  return s?.status === 'open' ? s : undefined;
};

// What the request names doesn't exist: answered with 404 and this message (app.ts).
export class NotFound extends Error {}

export async function requireSession(db: Db, id: number): Promise<Session> {
  const session = await getSession(db, id);
  if (!session) throw new NotFound('No such session');
  return session;
}

export async function requireOpenSession(db: Db, id: number): Promise<Session> {
  const session = await openSession(db, id);
  if (!session) throw new NotFound('No such open session');
  return session;
}

export function requireRepo(db: Db, path: string): RepoRow {
  const repo = findRepo(db, path);
  if (!repo) throw new NotFound('Repo not opened');
  return repo;
}

// A session with its repo's row.
export async function requireSessionRepo(
  db: Db,
  id: number,
): Promise<{ session: Session; repo: RepoRow }> {
  const session = await requireSession(db, id);
  const repo = findRepo(db, session.repo);
  if (!repo) throw new NotFound('No such session');
  return { session, repo };
}

// The agent a long request waits on (consolidation, explain, expand) is cancelled when the
// client goes away, the session is closed or the app closes.
export function requestSignal(
  agentRuns: AgentRuns,
  res: ServerResponse,
  sessionId: number,
): AbortSignal {
  const gone = new AbortController();
  res.once('close', () => !res.writableFinished && gone.abort());
  return AbortSignal.any([gone.signal, agentRuns.sessionSignal(sessionId)]);
}

// Answers a long agent request (explain, node chat) as an NDJSON stream: `{step: 'waiting'}`,
// then `{step: 'queued' | 'working'}` as `run` reports them (runOnce's onStatus), then the object
// `run` returns, or `{error}` when it throws.
export async function streamAgentReply(
  reply: FastifyReply,
  run: (onStatus: (step: 'queued' | 'working') => void) => Promise<object>,
): Promise<void> {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
  const send = (o: object) => res.write(`${JSON.stringify(o)}\n`);
  try {
    send({ step: 'waiting' });
    send(await run((step) => send({ step })));
  } catch (e) {
    send({ error: errorMessage(e) });
  } finally {
    res.end();
  }
}
