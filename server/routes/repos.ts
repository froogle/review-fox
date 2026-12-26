import type { FastifyInstance } from 'fastify';

import { type NoGitHub, NoGitHubRemote } from '../github/github';
import { PrLookupFailed, repoPrs, searchPrs } from '../github/repoPrs';
import { parsePrRef } from '../sessions/prSessions';
import { listRepos, openRepo } from '../settings/repos';
import {
  getSettings,
  type Settings,
  SettingsError,
  type SettingsResponse,
  updateSettings,
} from '../settings/settings';
import { readVersion } from '../update/version';
import { requireRepo, type RouteContext } from './context';

const PR_URL = /^https?:\/\//i;

async function orNoGitHub<T>(answer: () => Promise<T>): Promise<T | NoGitHub> {
  try {
    return await answer();
  } catch (e) {
    if (e instanceof NoGitHubRemote) return { noGitHubRemote: e.message };
    throw e;
  }
}

export function registerRepoRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { db, github, now } = ctx;

  // Repo discovery reads the saved roots/depth on every request, so a settings change applies at once.
  const settings = () => getSettings(db, ctx.roots);
  const withVersion = async (s: Settings): Promise<SettingsResponse> => ({
    ...s,
    version: await readVersion(ctx.appDir),
  });
  app.get('/api/settings', () => withVersion(settings()));
  app.put<{ Body: Record<string, unknown> }>(
    '/api/settings',
    { schema: { body: { type: 'object' } } },
    async (req, reply) => {
      try {
        return await withVersion(await updateSettings(db, ctx.roots, req.body));
      } catch (e) {
        if (e instanceof SettingsError)
          return reply.code(400).send({ field: e.field ?? undefined, error: e.message });
        throw e;
      }
    },
  );

  app.get('/api/repos', () => {
    const { roots, scanDepth } = settings();
    return listRepos(db, roots, scanDepth);
  });

  app.post<{ Body: { path: string } }>(
    '/api/repos/open',
    {
      schema: {
        body: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } },
      },
    },
    async (req, reply) => {
      const { roots, scanDepth } = settings();
      if (!(await openRepo(db, roots, req.body.path, now(), scanDepth))) {
        return reply.code(404).send({ error: 'Not a repo under the configured roots' });
      }
      return { ok: true };
    },
  );

  app.get<{ Querystring: { repo: string } }>(
    '/api/repo-prs',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['repo'],
          properties: { repo: { type: 'string' } },
        },
      },
    },
    async (req) => orNoGitHub(() => repoPrs(github, requireRepo(db, req.query.repo))),
  );

  app.get<{ Querystring: { repo: string; q: string } }>(
    '/api/prs',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['repo', 'q'],
          properties: { repo: { type: 'string' }, q: { type: 'string', maxLength: 200 } },
        },
      },
    },
    async (req, reply) => {
      const repo = requireRepo(db, req.query.repo);
      const q = req.query.q.trim();
      if (q === '')
        return reply.code(400).send({ error: 'Type an author, title or PR number to search' });
      try {
        return await orNoGitHub(async () => {
          const asked = PR_URL.test(q) ? `#${parsePrRef(q, await github.slug(repo))}` : q;
          return searchPrs(github, repo, asked);
        });
      } catch (e) {
        if (e instanceof PrLookupFailed) return reply.code(502).send({ error: e.message });
        throw e;
      }
    },
  );
}
