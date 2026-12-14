import type { FastifyInstance, FastifyReply } from 'fastify';

import { listDrafts } from '../drafts/drafts';
import { exportMarkdown } from '../drafts/exportMarkdown';
import type { Db } from '../infra/db';
import type { Exec } from '../infra/exec';
import { localBaseRef, localBases } from '../sessions/localSessions';
import { getSession, type SessionStore } from '../sessions/sessionStore';
import { idParam, requireRepo } from './context';

// GET /api/sessions/:id/export.
export type ReviewExport = ReturnType<typeof exportMarkdown>;

// Routes for local sessions (#32).
export function registerLocalRoutes(
  app: FastifyInstance,
  { db, exec, sessions }: { db: Db; exec: Exec; sessions: SessionStore },
): void {
  app.get<{ Querystring: { repo: string } }>(
    '/api/local-bases',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['repo'],
          properties: { repo: { type: 'string' } },
        },
      },
    },
    async (req) => {
      const repo = requireRepo(db, req.query.repo);
      return localBases(exec, repo.path);
    },
  );

  app.post<{ Body: { repo: string; base?: string } }>(
    '/api/local-sessions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['repo'],
          properties: { repo: { type: 'string' }, base: { type: 'string' } },
        },
      },
    },
    async (req) => {
      const repo = requireRepo(db, req.body.repo);
      return sessions.create(repo, {
        kind: 'local',
        baseRef: await localBaseRef(exec, repo.path, req.body.base),
      });
    },
  );

  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/export',
    { schema: idParam },
    async (req, reply): Promise<ReviewExport | FastifyReply> => {
      const session = await getSession(db, req.params.id);
      if (session?.kind !== 'local')
        return reply.code(404).send({ error: 'No such local session' });
      return exportMarkdown(session, listDrafts(db, session.id));
    },
  );

  // Re-snapshot the working tree and move the session there, re-anchoring drafts like a rebase
  // (#18): progress in `session.rebase`, dismissed with DELETE /api/sessions/:id/rebase.
  app.post<{ Params: { id: number } }>(
    '/api/sessions/:id/refresh-snapshot',
    { schema: idParam },
    async (req, reply) => {
      const session = await getSession(db, req.params.id);
      if (session?.status !== 'open' || session.kind !== 'local') {
        return reply.code(404).send({ error: 'No such open local session' });
      }
      return sessions.rebase(session);
    },
  );
}
