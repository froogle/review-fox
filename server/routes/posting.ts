import type { FastifyInstance } from 'fastify';

import { isEmptyReview, NOTHING_TO_POST, OWN_PR_REFUSED } from '../../shared/review';
import { AgentRunError, runOnce } from '../agents/runOnce';
import { CARTOGRAPHER } from '../diagram/cartographer';
import {
  applyConsolidation,
  buildConsolidationPrompt,
  consolidationSpec,
} from '../drafts/consolidation';
import { type Draft, isPostable, listDrafts } from '../drafts/drafts';
import {
  draftItem,
  isOwnPr,
  listPostedReviews,
  postReview,
  type PreviewComment,
  previewContext,
  renderPreview,
  REVIEW_EVENTS,
  type ReviewEvent,
} from '../drafts/posting';
import { GhPostError } from '../github/github';
import { agentInput } from '../sessions/runNames';
import {
  idParam,
  prOnly,
  requestSignal,
  requireOpenSession,
  requireSession,
  type RouteContext,
} from './context';

export function registerPostingRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { db, exec, github, now, reviews } = ctx;
  const pr = prOnly(db);

  const postingDeps = { db, exec, github, now };

  const reviewStillRunning = (sessionId: number): boolean =>
    reviews
      .latest(sessionId)
      .filter((run) => run.agentKey !== CARTOGRAPHER.key)
      .some((run) => run.status === 'queued' || run.status === 'working');

  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/post-preview',
    { schema: idParam, preHandler: pr },
    async (req) => {
      const session = await requireSession(db, req.params.id);
      const sessionDrafts = listDrafts(db, session.id);
      const preview = await renderPreview(
        sessionDrafts.filter(isPostable).map(draftItem),
        '',
        await previewContext(postingDeps, session, sessionDrafts),
      );
      return { ...preview, reviewStillRunning: reviewStillRunning(session.id) };
    },
  );

  app.post<{ Params: { id: number }; Body: { polishMine?: boolean } | undefined }>(
    '/api/sessions/:id/consolidated-preview',
    {
      schema: {
        ...idParam,
        body: { type: 'object', properties: { polishMine: { type: 'boolean' } } },
      },
      preHandler: pr,
    },
    async (req, reply) => {
      const session = await requireOpenSession(db, req.params.id);
      if (reviewStillRunning(session.id))
        return reply.code(409).send({ error: 'The review is still running' });
      const signal = requestSignal(reviews, reply.raw, session.id);
      const sessionDrafts = listDrafts(db, session.id);
      const postable = sessionDrafts.filter(isPostable);
      const previewCtx = await previewContext(postingDeps, session, sessionDrafts);
      if (postable.length === 0) return renderPreview([], '', previewCtx);

      const author = (d: Draft) =>
        d.agentRunId === null ? 'user' : `${reviews.get(d.agentRunId)?.name ?? 'an'} agent`;
      const polishMine = req.body?.polishMine ?? false;
      const prompt = buildConsolidationPrompt(postable, polishMine, author);
      const input = agentInput(session, prompt);
      let result;
      try {
        result = await runOnce(reviews.runner, consolidationSpec(), input, {
          signal,
        });
      } catch (e) {
        if (e instanceof AgentRunError)
          return reply.code(502).send({ error: `Consolidation failed: ${e.message}` });
        throw e;
      }
      return renderPreview(
        applyConsolidation(postable, result, polishMine),
        result.summary,
        previewCtx,
      );
    },
  );

  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/posted-reviews',
    { schema: idParam },
    async (req) => {
      await requireSession(db, req.params.id);
      return listPostedReviews(db, req.params.id);
    },
  );

  app.post<{
    Params: { id: number };
    Body: {
      event: ReviewEvent;
      body: string;
      comments: PreviewComment[];
      summaryDraftIds: number[];
      followUpDraftIds?: number[];
      another?: boolean;
    };
  }>(
    '/api/sessions/:id/posted-reviews',
    {
      preHandler: pr,
      schema: {
        ...idParam,
        body: {
          type: 'object',
          required: ['event', 'body', 'comments', 'summaryDraftIds'],
          properties: {
            event: { enum: REVIEW_EVENTS },
            body: { type: 'string' },
            another: { type: 'boolean' }, // required once a review was posted for the session
            // The drafts the preview put in the summary; each comment names its own (#20).
            summaryDraftIds: { type: 'array', items: { type: 'integer' } },
            // Accepted follow-ups to post as replies in their threads (#24), bodies from the drafts.
            followUpDraftIds: { type: 'array', items: { type: 'integer' } },
            comments: {
              type: 'array',
              items: {
                type: 'object',
                required: ['path', 'line', 'endLine', 'body', 'draftIds'],
                properties: {
                  path: { type: 'string', minLength: 1 },
                  line: { type: 'integer', minimum: 1 },
                  endLine: { type: 'integer', minimum: 1 },
                  body: { type: 'string', minLength: 1 },
                  draftIds: { type: 'array', items: { type: 'integer' }, minItems: 1 },
                },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const session = await requireSession(db, req.params.id);
      if (reviewStillRunning(session.id))
        return reply.code(409).send({ error: 'The review is still running' });
      const { another, ...review } = req.body;
      if (!another && listPostedReviews(db, session.id).length > 0) {
        return reply.code(409).send({ error: 'A review was already posted for this session' });
      }
      if (review.event !== 'COMMENT' && (await isOwnPr(postingDeps, session)))
        return reply.code(422).send({ error: OWN_PR_REFUSED });
      if (isEmptyReview({ ...review, followUps: review.followUpDraftIds?.length ?? 0 }))
        return reply.code(422).send({ error: NOTHING_TO_POST });
      try {
        return await postReview(postingDeps, session, review);
      } catch (e) {
        if (e instanceof GhPostError)
          return reply.code(502).send({ error: `GitHub rejected the review: ${e.message}` });
        throw e;
      }
    },
  );
}
