import type { FastifyInstance } from 'fastify';

import { buildDraftChatPrompt, draftChatSpec, draftThreads } from '../ask/draftChat';
import {
  addDraft,
  deleteDraft,
  describeDuplicate,
  describeThread,
  type Draft,
  type DraftChanges,
  type DraftView,
  getDraft,
  isDismissedBefore,
  isOnDiff,
  listDrafts,
  updateDraft,
} from '../drafts/drafts';
import { listChangedFiles } from '../git/diff';
import { sessionRange } from '../sessions/session';
import { registerChatThread } from './chatThreadRoutes';
import { idParam, requireSession, type RouteContext } from './context';

const POSTED = 'This draft was posted'; // a posted draft keeps what was sent (#20)
// A suppressed draft (#22) only becomes a suggestion again (Restore) before anything else.
const SUPPRESSED = 'Restore this draft first';
const DISMISSED_BEFORE = 'Dismissed before: this stays held back';
const KEEP_DISCARDED = 'A discarded suggestion is kept, so it stays dismissed';

export function registerDraftRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { db, exec, agentRuns } = ctx;

  const named = (d: Draft): DraftView => {
    const duplicateOf = describeDuplicate(db, d);
    return {
      ...d,
      agentName: d.agentRunId === null ? null : (agentRuns.get(d.agentRunId)?.name ?? null),
      duplicateOf,
      dismissedBefore: isDismissedBefore(duplicateOf),
      thread: describeThread(db, d),
    };
  };

  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/drafts',
    { schema: idParam },
    async (req) => {
      await requireSession(db, req.params.id);
      return listDrafts(db, req.params.id).map(named);
    },
  );

  // Your own comment: always accepted, anchored to the session's head (spec §9).
  app.post<{
    Params: { id: number };
    Body: { file: string; line: number; endLine?: number; body: string };
  }>(
    '/api/sessions/:id/drafts',
    {
      schema: {
        ...idParam,
        body: {
          type: 'object',
          required: ['file', 'line', 'body'],
          properties: {
            file: { type: 'string', minLength: 1 },
            line: { type: 'integer', minimum: 1 },
            endLine: { type: 'integer', minimum: 1 },
            body: { type: 'string', minLength: 1 },
          },
        },
      },
    },
    async (req, reply) => {
      const range = sessionRange(exec, await requireSession(db, req.params.id));
      const { file, line, body } = req.body;
      const endLine = req.body.endLine ?? line;
      if (endLine < line) return reply.code(400).send({ error: 'endLine is before line' });
      const changed = (await listChangedFiles(range)).find((f) => f.path === file);
      return named(
        addDraft(db, {
          sessionId: req.params.id,
          origin: 'user',
          agentRunId: null,
          state: 'accepted',
          file,
          line,
          endLine,
          body,
          suggestedFix: null,
          anchoredSha: range.headSha,
          onDiff: changed !== undefined && isOnDiff(changed.hunks, line, endLine),
        }),
      );
    },
  );

  const draftParams = {
    params: {
      type: 'object',
      properties: { id: { type: 'integer' }, draftId: { type: 'integer' } },
    },
  };

  app.patch<{
    Params: { id: number; draftId: number };
    Body: DraftChanges;
  }>(
    '/api/sessions/:id/drafts/:draftId',
    {
      schema: {
        ...draftParams,
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            body: { type: 'string', minLength: 1 },
            state: { enum: ['suggested', 'accepted', 'discarded'] },
            suggestedFix: { type: ['string', 'null'] },
          },
        },
      },
    },
    async (req, reply) => {
      const { id, draftId } = req.params;
      const draft = getDraft(db, id, draftId);
      if (draft?.state === 'posted') return reply.code(409).send({ error: POSTED });
      if (
        draft?.state === 'suppressed' &&
        (req.body.body !== undefined ||
          req.body.suggestedFix !== undefined ||
          req.body.state !== 'suggested')
      )
        return reply.code(409).send({ error: SUPPRESSED });
      if (draft?.state === 'suppressed' && isDismissedBefore(describeDuplicate(db, draft)))
        return reply.code(409).send({ error: DISMISSED_BEFORE });
      if (draft?.origin === 'user' && req.body.state === 'suggested')
        return reply.code(400).send({ error: 'Your own drafts are not suggestions' });
      const updated = updateDraft(db, id, draftId, req.body);
      return updated ? named(updated) : reply.code(404).send({ error: 'No such draft' });
    },
  );

  app.delete<{ Params: { id: number; draftId: number } }>(
    '/api/sessions/:id/drafts/:draftId',
    { schema: draftParams },
    async (req, reply) => {
      const draft = getDraft(db, req.params.id, req.params.draftId);
      if (draft?.state === 'posted') return reply.code(409).send({ error: POSTED });
      if (draft?.state === 'discarded' && draft.origin === 'agent')
        return reply.code(409).send({ error: KEEP_DISCARDED });
      if (!deleteDraft(db, req.params.id, req.params.draftId))
        return reply.code(404).send({ error: 'No such draft' });
      return reply.code(204).send();
    },
  );

  registerChatThread(app, ctx, {
    path: '/api/sessions/:id/drafts/:key/chat',
    store: draftThreads(db),
    spec: draftChatSpec,
    buildPrompt: (deps, session, key, question) =>
      /^[1-9]\d*$/.test(key)
        ? buildDraftChatPrompt(deps, session, Number(key), question)
        : Promise.resolve(undefined),
    subject: 'draft',
  });
}
