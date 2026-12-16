import type { FastifyInstance, FastifyRequest } from 'fastify';

import { errorMessage } from '../../shared/errors';
import { terminalName } from '../agents/hcTerminal';
import { type PromptView, type ReviewPlan, reviewPlan } from '../review/plan';
import { overriddenAgents } from '../review/promptOverrides';
import type { SessionEvent } from '../review/runs/storedRuns';
import { runName } from '../sessions/runNames';
import { getSession, hasSession } from '../sessions/sessionStore';
import {
  agentParams,
  idParam,
  NotFound,
  openSession,
  requireOpenSession,
  requireSession,
  type RouteContext,
} from './context';

// GET /api/sessions/:id/config.
export interface SessionConfig {
  error: string | null; // the repo config's, shown in the UI
  reviewerErrors: string[];
  customised: string[];
}

// GET /api/runner: which runner features the UI can offer.
export interface RunnerInfo {
  terminals: boolean; // agents run in hc terminals: "Open in terminal"
  fallback: string | null; // why agents run with claude -p instead of the default hc
}

// Running the reviewers and the Cartographer, their state, transcripts and terminals, and the
// session's event stream.
export function registerAgentRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { db, agentRuns, sessions, terminals, runnerFallback, openStreams } = ctx;

  // Starts every reviewer that isn't already running, plus the Cartographer, then the follow-up
  // agent if there's pushback (#23).
  app.post<{ Params: { id: number } }>(
    '/api/sessions/:id/review',
    { schema: idParam },
    async (req) => {
      const session = await requireOpenSession(db, req.params.id);
      return agentRuns.startReview(await reviewPlan(ctx, session));
    },
  );

  // Re-run everything (#33): a new run of every reviewer (built-in + extra) and the Cartographer,
  // `regenerateBaseMap` also rebuilding the cached base map, `wholePr` reviewing the whole PR even
  // when it was reviewed before (#79). The UI rebases (PR) or refreshes the
  // snapshot (local) first. 409 while an agent or a rebase/refresh is running. No body is neither
  // option.
  app.post<{
    Params: { id: number };
    Body: { regenerateBaseMap?: boolean; wholePr?: boolean } | undefined;
  }>(
    '/api/sessions/:id/rerun-all',
    {
      preValidation: (req, _reply, done) => {
        req.body ??= {};
        done();
      },
      schema: {
        ...idParam,
        body: {
          type: 'object',
          properties: { regenerateBaseMap: { type: 'boolean' }, wholePr: { type: 'boolean' } },
        },
      },
    },
    async (req, reply) => {
      const session = await requireOpenSession(db, req.params.id);
      const busy = sessions.busy(session);
      if (busy === 'rebasing')
        return reply.code(409).send({ error: 'Wait for the rebase or refresh to finish' });
      if (busy === 'agents')
        return reply.code(409).send({ error: 'Agents are still running; wait for them to finish' });
      const p = await reviewPlan(ctx, session, { wholePr: req.body?.wholePr === true });
      // Not startReview: a second quick Re-run everything must get the 409 its starts throw.
      const regenerateBaseMap = req.body?.regenerateBaseMap === true;
      const started = p.agents.map((r) => agentRuns.start(p, r, { regenerateBaseMap }));
      void agentRuns.startFollowUp(p); // on pushback (#23)
      return started;
    },
  );

  // Start (or retry) one agent.
  // Optional `extraInstructions` (#11) are appended to the prompt and stored on the run.
  // `regenerateBaseMap: true` (Cartographer) = Regenerate map (spec §7).
  app.post<{
    Params: { id: number; key: string };
    Body: { extraInstructions?: string; regenerateBaseMap?: boolean } | undefined;
  }>('/api/sessions/:id/agents/:key/run', { schema: agentParams }, async (req, reply) => {
    const session = await openSession(db, req.params.id);
    const p = session && (await reviewPlan(ctx, session));
    const reviewer = p?.agent(req.params.key);
    if (!p || !reviewer) return reply.code(404).send({ error: 'No such open session or agent' });
    return agentRuns.start(p, reviewer, runOptions(req.body));
  });

  app.get('/api/runner', (): RunnerInfo => ({
    terminals: terminals !== undefined,
    fallback: runnerFallback,
  }));

  // "Open in terminal" (hc backend): attach a terminal emulator to the agent's running hc terminal.
  app.post<{ Params: { id: number; key: string } }>(
    '/api/sessions/:id/agents/:key/terminal',
    { schema: agentParams },
    async (req, reply) => {
      const session = await openSession(db, req.params.id);
      const known = session && (await reviewPlan(ctx, session)).agent(req.params.key);
      if (!terminals || !session || !known)
        return reply.code(404).send({ error: 'No such open session or agent, or no hc terminals' });
      const run = agentRuns.latest(session.id).find((r) => r.agentKey === req.params.key);
      if (run?.status !== 'working')
        return reply.code(409).send({ error: 'The agent is not running' });
      const name = terminalName(
        runName(session, run.step === 'base-map' ? 'base-map' : req.params.key),
      );
      const command = `hc attach ${name}`;
      try {
        await terminals.open(name);
      } catch (e) {
        return reply
          .code(502)
          .send({ error: `Could not open a terminal: ${errorMessage(e)}`, command });
      }
      return { command };
    },
  );

  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/agents',
    { schema: idParam },
    async (req) => {
      await requireSession(db, req.params.id);
      return agentRuns.latest(req.params.id);
    },
  );

  // A run's stored transcript (#11), for the agent detail view after the run or a restart.
  app.get<{ Params: { id: number; runId: number } }>(
    '/api/sessions/:id/runs/:runId/transcript',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'integer' }, runId: { type: 'integer' } },
        },
      },
    },
    async (req, reply) =>
      agentRuns.transcript(req.params.id, req.params.runId) ??
      reply.code(404).send({ error: 'No such run' }),
  );

  // SSE: `runs` (snapshot on connect), then `run` (a run changed) and `transcript` events.
  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/events',
    { schema: idParam },
    async (req, reply) => {
      if (!hasSession(db, req.params.id)) throw new NotFound('No such session');
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      const send = (e: { event: string; data: unknown }) =>
        res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
      send({ event: 'runs', data: agentRuns.latest(req.params.id) });
      const unsubscribe = agentRuns.subscribe(req.params.id, (e: SessionEvent) => send(e));
      const done = () => {
        openStreams.delete(done);
        unsubscribe();
        if (!res.writableEnded) res.end();
      };
      openStreams.add(done);
      req.raw.on('close', done);
    },
  );

  // An agent's system prompt as this session would send it (#45), with the repo config at the
  // base commit applied: `view` reads it from the session's plan, after saving or resetting the
  // session's repo's prompt override when it does. 404: unknown session or agent. 400: changing an
  // agent whose prompt can't be edited, or invalid text. 409: the repo config is invalid.
  async function promptResponse(
    req: FastifyRequest<{ Params: { id: number; key: string } }>,
    view: (p: ReviewPlan, key: string) => PromptView | undefined,
  ): Promise<PromptView> {
    const session = await getSession(db, req.params.id);
    const p = session && (await reviewPlan(ctx, session));
    const shown = p && view(p, req.params.key);
    if (!shown) throw new NotFound('No such session or agent');
    return shown;
  }
  const promptUrl = '/api/sessions/:id/agents/:key/prompt';

  app.get<{ Params: { id: number; key: string } }>(promptUrl, { schema: agentParams }, (req) =>
    promptResponse(req, (p, key) => p.promptView(key)),
  );

  // Save the session's repo's prompt override for the agent; returns the updated prompt view.
  app.put<{ Params: { id: number; key: string }; Body: { text: string } }>(
    promptUrl,
    {
      schema: {
        ...agentParams,
        body: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
      },
    },
    (req) => promptResponse(req, (p, key) => p.savePrompt(key, req.body.text, ctx.now())),
  );

  // Reset to default: delete the override (if any); returns the updated prompt view.
  app.delete<{ Params: { id: number; key: string } }>(promptUrl, { schema: agentParams }, (req) =>
    promptResponse(req, (p, key) => p.resetPrompt(key)),
  );

  // The base commit's .pr-review/config.json: `error` is shown in the UI (runs fail with it too).
  // `reviewerErrors`: .pr-review/reviewers/ files that could not become a reviewer (not run).
  // `customised`: the agents the session's repo has a prompt override for (the cards' marker).
  app.get<{ Params: { id: number } }>(
    '/api/sessions/:id/config',
    { schema: idParam },
    async (req): Promise<SessionConfig> => {
      const session = await requireSession(db, req.params.id);
      const { config, reviewerErrors } = await reviewPlan(ctx, session);
      return {
        error: config.ok ? null : config.error,
        reviewerErrors,
        customised: overriddenAgents(db, session.repo),
      };
    },
  );
}

// A run's options from its request: blank extra instructions are none.
function runOptions(
  body: { extraInstructions?: string; regenerateBaseMap?: boolean } | undefined,
): {
  extraInstructions: string | null;
  regenerateBaseMap: boolean;
} {
  const extra = body?.extraInstructions;
  return {
    extraInstructions: typeof extra === 'string' && extra.trim() ? extra.trim() : null,
    regenerateBaseMap: body?.regenerateBaseMap === true,
  };
}
