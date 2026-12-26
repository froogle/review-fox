import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';

import type { AgentSpec } from '../agents/runner';
import { runOnce } from '../agents/runOnce';
import type { ChatThreads } from '../ask/chatThread';
import type { GitHub } from '../github/github';
import type { Db } from '../infra/db';
import type { Exec } from '../infra/exec';
import type { AgentRuns } from '../review/runs/agentRuns';
import { agentInput } from '../sessions/runNames';
import type { Session } from '../sessions/session';
import {
  idParam,
  requestSignal,
  requireOpenSession,
  requireSession,
  type RouteContext,
  streamAgentReply,
} from './context';

export interface ChatThreadRoute {
  path: `${string}:key${string}`;
  store: ChatThreads;
  spec: () => AgentSpec<{ answer: string }>;
  buildPrompt: (
    deps: { db: Db; exec: Exec; github: GitHub; agentRuns: AgentRuns },
    session: Session,
    key: string,
    question: string,
  ) => Promise<string | undefined>;
  subject: string;
}

const isSubjectGone = (e: unknown) =>
  e instanceof Database.SqliteError && e.code === 'SQLITE_CONSTRAINT_FOREIGNKEY';

export function registerChatThread(
  app: FastifyInstance,
  ctx: RouteContext,
  { path, store, spec, buildPrompt, subject }: ChatThreadRoute,
): void {
  type ThreadParams = { id: number; key: string };
  const { db, exec, github, now, runner, agentRuns } = ctx;
  const running = new Set<string>();

  app.get<{ Params: ThreadParams }>(path, { schema: idParam }, async (req) => {
    const session = await requireSession(db, req.params.id);
    return { turns: store.list(session.id, req.params.key), headSha: session.headSha };
  });

  app.post<{ Params: ThreadParams; Body: { message: string } }>(
    path,
    {
      schema: {
        ...idParam,
        body: {
          type: 'object',
          required: ['message'],
          properties: { message: { type: 'string', pattern: '\\S' } },
        },
      },
    },
    async (req, reply) => {
      const session = await requireOpenSession(db, req.params.id);
      const key = req.params.key;
      const { message } = req.body;
      const thread = `${session.id}:${key}`;
      if (running.has(thread))
        return reply
          .code(409)
          .send({ error: `A question about this ${subject} is already running` });
      running.add(thread);
      try {
        const signal = requestSignal(agentRuns, reply.raw, session.id);
        const prompt = await buildPrompt({ db, exec, github, agentRuns }, session, key, message);
        if (prompt === undefined)
          return await reply.code(404).send({ error: `No such ${subject}` });

        await streamAgentReply(reply, async (onStatus) => {
          const input = agentInput(session, prompt);
          const { answer } = await runOnce(runner, spec(), input, { signal, onStatus });
          try {
            store.save(session, key, { question: message, answer }, now());
          } catch (e) {
            if (!isSubjectGone(e)) throw e;
          }
          return { answer };
        });
      } finally {
        running.delete(thread);
      }
    },
  );

  app.delete<{ Params: ThreadParams }>(path, { schema: idParam }, async (req, reply) => {
    const session = await requireOpenSession(db, req.params.id);
    const key = req.params.key;
    if (running.has(`${session.id}:${key}`))
      return reply.code(409).send({ error: `A question about this ${subject} is still running` });
    store.clear(session.id, key);
    return reply.code(204).send();
  });
}
