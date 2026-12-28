import { join } from 'node:path';

import { openDb } from '../infra/db';
import { exec } from '../infra/exec';
import type { ReviewApiOptions, Session } from '../review/api';
import { getSession } from '../sessions/sessionStore';
import { fakeGitHub, fakePr } from './fakeGitHub';
import { makeFixtureRepo, makeTempHome } from './fixtures';
import { openTestSession } from './testApp';

export interface ReviewSession {
  options: Omit<ReviewApiOptions, 'runner'>;
  session: Session;
  closeSession: () => Promise<void>;
  close: () => Promise<void>;
}

export async function openReviewSession(): Promise<ReviewSession> {
  const { tmp, home, root, remove } = makeTempHome();
  const github = fakeGitHub({ prs: [fakePr({ number: 7 })] });
  const fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 7);
  const { app, session: opened } = await openTestSession(
    { home, roots: [root], github },
    fixture.path,
  );
  const db = openDb(home);
  const session = await getSession(db, opened.id);
  if (!session) throw new Error(`no session ${opened.id}`);
  return {
    options: { db, exec, github, home, now: () => new Date() },
    session,
    closeSession: async () => {
      const res = await app.inject({ method: 'POST', url: `/api/sessions/${opened.id}/close` });
      if (res.statusCode >= 300) throw new Error(`close ${opened.id}: ${res.statusCode}`);
    },
    close: async () => {
      await app.close();
      db.close();
      remove();
    },
  };
}
