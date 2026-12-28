import type { FastifyInstance } from 'fastify';

import { AgentRunError } from '../agents/runOnce';
import { buildNodeChatPrompt, nodeChatSpec, nodeThreads, threadNodeIds } from '../ask/nodeChat';
import { expandNode, type ExpandTarget } from '../diagram/expand';
import {
  type DiagramLayout,
  diagramLayoutSchema,
  getSessionDiagram,
  saveDiagramLayout,
} from '../diagram/sessionDiagram';
import { registerChatThread } from './chatThreadRoutes';
import { idParam, openSession, requestSignal, requireSession, type RouteContext } from './context';

export function registerDiagramRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { db, exec, now, reviews } = ctx;

  // The Cartographer's latest successful map for this session (spec §7); 404 until there is one.
  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/diagram',
    { schema: idParam },
    async (req, reply) => {
      return (
        getSessionDiagram(db, req.params.id) ?? reply.code(404).send({ error: 'No diagram yet' })
      );
    },
  );

  // The user's manual layout (#23): saved after each drag, cleared by Reset layout.
  app.put<{ Params: { id: number }; Body: DiagramLayout }>(
    '/api/sessions/:id/diagram/layout',
    { schema: { ...idParam, body: diagramLayoutSchema } },
    async (req, reply) => {
      if (!saveDiagramLayout(db, req.params.id, req.body))
        return reply.code(404).send({ error: 'No diagram yet' });
      return reply.code(204).send();
    },
  );
  app.delete<{ Params: { id: number } }>(
    '/api/sessions/:id/diagram/layout',
    { schema: idParam },
    async (req, reply) => {
      if (!saveDiagramLayout(db, req.params.id, null))
        return reply.code(404).send({ error: 'No diagram yet' });
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: number }; Body: ExpandTarget }>(
    '/api/sessions/:id/diagram/expand',
    {
      schema: {
        ...idParam,
        body: {
          type: 'object',
          properties: { nodeId: { type: 'string' }, file: { type: 'string', minLength: 1 } },
          oneOf: [{ required: ['nodeId'] }, { required: ['file'] }],
        },
      },
    },
    async (req, reply) => {
      const session = await openSession(db, req.params.id);
      let diagram;
      try {
        diagram =
          session &&
          (await expandNode(
            { db, exec, now, runner: reviews.runner },
            session,
            req.body,
            requestSignal(reviews, reply.raw, session.id),
          ));
      } catch (e) {
        if (e instanceof AgentRunError)
          return reply.code(502).send({ error: `Expanding failed: ${e.message}` });
        throw e;
      }
      return diagram ?? reply.code(404).send({ error: 'No such open session or diagram node' });
    },
  );

  // The nodes of the current map that have a chat thread (#45); none without a map; still
  // readable after the session is closed.
  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/diagram/chat',
    { schema: idParam },
    async (req) => {
      const session = await requireSession(db, req.params.id);
      return { nodeIds: threadNodeIds(db, session.id) };
    },
  );

  registerChatThread(app, ctx, {
    path: '/api/sessions/:id/diagram/chat/:key',
    store: nodeThreads(db),
    spec: nodeChatSpec,
    buildPrompt: buildNodeChatPrompt,
    subject: 'diagram node',
  });
}
