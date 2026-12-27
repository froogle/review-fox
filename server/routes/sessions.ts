import type { FastifyInstance } from 'fastify';

import { listDrafts } from '../drafts/drafts';
import { parsePrRef } from '../sessions/prSessions';
import { HeadGone, listOpenSessions } from '../sessions/sessionStore';
import {
  idParam,
  prOnly,
  requireOpenSession,
  requireRepo,
  requireSession,
  requireSessionRepo,
  type RouteContext,
} from './context';

// GET /api/sessions/:id/close-check: what closing would lose.
export interface CloseCheck {
  unsentDrafts: number;
  runningAgents: string[]; // their names
}

// GET /api/sessions/:id/remote-head: the PR's head on GitHub now.
export interface RemoteHead {
  headSha: string;
  changed: boolean; // since the session's own head
}

export function registerSessionRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { db, github, agentRuns, sessions } = ctx;
  const pr = prOnly(db);

  app.post<{ Body: { repo: string; pr: string | number } }>(
    '/api/sessions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['repo', 'pr'],
          properties: { repo: { type: 'string' }, pr: { type: ['string', 'integer'] } },
        },
      },
    },
    async (req) => {
      const repo = requireRepo(db, req.body.repo);
      return sessions.create(repo, {
        kind: 'pr',
        prNumber: parsePrRef(req.body.pr, await github.slug(repo)),
      });
    },
  );

  app.get('/api/sessions', () => listOpenSessions(db));

  app.get<{ Params: { id: number } }>('/api/sessions/:id', { schema: idParam }, (req) =>
    requireSession(db, req.params.id),
  );

  // What closing would lose, for the confirm (#39): accepted drafts not yet sent (posted ones are
  // 'posted', #20; stale ones count too; a local session's exports aren't recorded) and the agents
  // that would be cancelled.
  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/close-check',
    { schema: idParam },
    async (req): Promise<CloseCheck> => {
      const session = await requireSession(db, req.params.id);
      const accepted = listDrafts(db, session.id).filter((d) => d.state === 'accepted').length;
      const running = agentRuns
        .latest(session.id)
        .filter((r) => r.status === 'queued' || r.status === 'working');
      return { unsentDrafts: accepted, runningAgents: running.map((r) => r.name) };
    },
  );

  app.post<{ Params: { id: number } }>(
    '/api/sessions/:id/close',
    { schema: idParam },
    async (req, reply) => {
      const closed = await sessions.close(req.params.id);
      if (!closed) return reply.code(404).send({ error: 'No such session' });
      agentRuns.closed(closed.id);
      return closed;
    },
  );

  app.post<{ Params: { id: number } }>(
    '/api/sessions/:id/worktree',
    { schema: idParam },
    async (req, reply) => {
      const session = await requireOpenSession(db, req.params.id);
      const rebuilt = await sessions.rebuildWorktree(session.id).catch((e: unknown) => {
        if (e instanceof HeadGone) return e;
        throw e;
      });
      if (rebuilt instanceof HeadGone) return reply.code(409).send({ error: rebuilt.message });
      return rebuilt ?? reply.code(404).send({ error: 'No such open session' });
    },
  );

  // Read-only check for new commits on the PR (spec §11); never changes the session.
  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/remote-head',
    { schema: idParam, preHandler: pr },
    async (req): Promise<RemoteHead> => {
      const { session, repo } = await requireSessionRepo(db, req.params.id);
      const { headSha } = await github.pr(repo, session.prNumber);
      return { headSha, changed: headSha !== session.headSha };
    },
  );

  // Rebase onto the PR's new commits (spec §11), only when the user asks. Runs in the background;
  // poll GET /api/sessions/:id for `rebase` progress.
  app.post<{ Params: { id: number } }>(
    '/api/sessions/:id/rebase',
    { schema: idParam, preHandler: pr },
    async (req) => {
      const session = await requireOpenSession(db, req.params.id);
      return sessions.rebase(session);
    },
  );

  app.delete<{ Params: { id: number } }>(
    '/api/sessions/:id/rebase',
    { schema: idParam },
    async (req, reply) => {
      const session = await requireSession(db, req.params.id);
      sessions.dismissRebase(session);
      return reply.code(204).send();
    },
  );
}
