import { join } from 'node:path';

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';

import { limitConcurrency, MAX_CONCURRENT_AGENTS } from './agents/limit';
import type { AgentTerminals } from './agents/openTerminal';
import type { AgentRunner } from './agents/runner';
import { DraftsChanged } from './drafts/posting';
import { ghGitHub } from './github/ghGitHub';
import { type GitHub, withSlugCache } from './github/github';
import { openDb } from './infra/db';
import { type Exec, exec as realExec } from './infra/exec';
import { ConfigError } from './review/config';
import { BUILT_IN_AGENTS } from './review/plan';
import { OverrideError } from './review/promptOverrides';
import { ActiveRunError, AgentRuns } from './review/runs/agentRuns';
import { registerAgentRoutes } from './routes/agents';
import { registerCodeRoutes } from './routes/code';
import { NotFound, type RouteContext } from './routes/context';
import { registerDiagramRoutes } from './routes/diagram';
import { registerDraftRoutes } from './routes/drafts';
import { registerLocalRoutes } from './routes/local';
import { registerPostingRoutes } from './routes/posting';
import { registerRepoRoutes } from './routes/repos';
import { registerSessionRoutes } from './routes/sessions';
import { registerUpdateRoutes } from './routes/update';
import { BadBase } from './sessions/localSessions';
import { BadPrRef } from './sessions/prSessions';
import { RebaseConflict } from './sessions/rebase';
import { SessionStore } from './sessions/sessionStore';
import { type Launcher, UpdateCheck } from './update/update';

export interface AppOptions {
  home: string;
  roots: string[]; // default scan roots (REVIEW_FOX_ROOTS); roots saved in settings win
  appDir: string; // the review-fox checkout this server runs from; its package.json has the version
  now?: () => Date;
  exec?: Exec;
  github?: GitHub; // default: the gh CLI; tests pass a FakeGitHub
  runner: AgentRunner; // built in main.ts (CLI or hc backend); tests pass one over a fake claude
  terminals?: AgentTerminals; // only with the hc backend: "Open in terminal"
  runnerFallback?: string | null; // why the CLI backend runs instead of the default hc (chooseRunner)
  // Run the update check once the app is ready (main.ts). Off by default, so tests never reach
  // GitHub unless they ask GET /api/update with a FakeGitHub.
  checkUpdatesOnStart?: boolean;
  // Started by bin/review-fox (main.ts, REVIEW_FOX_LAUNCHER=1): Update & restart can be offered.
  launcher?: Launcher;
  // Start a session's review once it opens (#75; main.ts). Off by default, so a test's agents run
  // only when it asks for them.
  reviewOnOpen?: boolean;
}

const agentName = (key: string) => BUILT_IN_AGENTS.find((a) => a.key === key)?.name ?? key;

// Answers a request that threw: an expected error with its status and message, anything else as
// Fastify does by itself (400 for a request its schema refuses, 500 for the rest).
function answerError(error: unknown, _req: FastifyRequest, reply: FastifyReply): FastifyReply {
  if (error instanceof BadPrRef || error instanceof BadBase || error instanceof OverrideError)
    return reply.code(400).send({ error: error.message });
  if (error instanceof NotFound) return reply.code(404).send({ error: error.message });
  if (
    error instanceof RebaseConflict ||
    error instanceof ActiveRunError ||
    error instanceof ConfigError ||
    error instanceof DraftsChanged
  )
    return reply.code(409).send({ error: error.message });
  return reply.send(error);
}

export function buildApp(opts: AppOptions): FastifyInstance {
  const now = opts.now ?? (() => new Date());
  const exec = opts.exec ?? realExec;
  // `pr` in POST /api/sessions is a number or a URL/`#7` string: a deliberate union type, which
  // ajv's strict mode otherwise warns about at startup.
  const app = Fastify({ ajv: { customOptions: { allowUnionTypes: true } } });
  app.setErrorHandler(answerError);
  const db = openDb(opts.home);
  const github = withSlugCache(db, opts.github ?? ghGitHub(exec, join(opts.home, 'tmp')));
  // Every agent (reviewers, Cartographer, consolidation) must start through this one runner: it holds the shared cap.
  const runner = limitConcurrency(opts.runner, MAX_CONCURRENT_AGENTS);
  const agentRuns = new AgentRuns({
    db,
    exec,
    github,
    home: opts.home,
    runner,
    now,
    names: agentName,
  });
  const openStreams = new Set<() => void>();
  const sessions = new SessionStore({
    db,
    exec,
    github,
    home: opts.home,
    now,
    agents: agentRuns,
    reviewOnOpen: opts.reviewOnOpen === true,
  });
  app.addHook('onReady', () => sessions.recover());
  const update = new UpdateCheck({
    github,
    appDir: opts.appDir,
    home: opts.home,
    now,
    db,
    exec,
    launcher: opts.launcher,
    agentsRunning: () => agentRuns.anyRunning(),
  });
  app.addHook('onReady', () => update.loadResult());
  if (opts.checkUpdatesOnStart === true)
    app.addHook('onReady', (done) => {
      update.start();
      done();
    });
  // Before the HTTP server closes: it waits for open streams and requests waiting on agents.
  app.addHook('preClose', (done) => {
    for (const close of openStreams) close();
    agentRuns.stopAll();
    done();
  });
  app.addHook('onClose', async () => {
    await sessions.settled();
    db.close();
  });

  const ctx: RouteContext = {
    db,
    exec,
    github,
    now,
    runner,
    agentRuns,
    sessions,
    roots: opts.roots,
    appDir: opts.appDir,
    terminals: opts.terminals,
    runnerFallback: opts.runnerFallback ?? null,
    openStreams,
  };
  registerRepoRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  registerLocalRoutes(app, ctx);
  registerAgentRoutes(app, ctx);
  registerDiagramRoutes(app, ctx);
  registerCodeRoutes(app, ctx);
  registerDraftRoutes(app, ctx);
  registerPostingRoutes(app, ctx);
  registerUpdateRoutes(app, update, opts.launcher);

  return app;
}
