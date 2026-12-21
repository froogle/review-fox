import type { FastifyInstance } from 'fastify';

import { type AgentEvent, type AgentRunner, EventQueue } from '../agents/runner';
import { type AppOptions, buildApp } from '../app';
import type { Session } from '../sessions/session';
import { createSessionAndWait, testAppDir } from './fixtures';

// For tests that don't look at what agents do: every run fails straight away.
export const noRunner: AgentRunner = {
  start: () => {
    const events = new EventQueue<AgentEvent<never>>();
    events.push({ type: 'status', status: 'error', error: 'No agent runner configured' });
    events.end();
    return { events };
  },
  cancel: () => {
    // Nothing to cancel: every run has already ended.
  },
};

type TestAppOptions = Omit<AppOptions, 'appDir' | 'runner'> &
  Partial<Pick<AppOptions, 'appDir' | 'runner'>>;

// The app, run from this checkout and with `noRunner` unless `opts` says otherwise.
export const testApp = (opts: TestAppOptions): FastifyInstance =>
  buildApp({ appDir: testAppDir, runner: noRunner, ...opts });

// An app with the repo at `path` opened and a finished session of its PR `pr`.
export async function openTestSession(
  opts: TestAppOptions,
  path: string,
  pr = 7,
): Promise<{ app: FastifyInstance; session: Session }> {
  const app = testApp(opts);
  await app.inject({ method: 'POST', url: '/api/repos/open', payload: { path } });
  return { app, session: await createSessionAndWait(app, path, pr) };
}

export const patchDraft = (app: FastifyInstance, sessionId: number, id: number, payload: object) =>
  app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}/drafts/${id}`, payload });
