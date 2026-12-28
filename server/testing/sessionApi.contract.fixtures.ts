import { join } from 'node:path';

import { openDb } from '../infra/db';
import { exec } from '../infra/exec';
import type { ReviewApiOptions } from '../review/api';
import { fakeGitHub, fakePr } from './fakeGitHub';
import { makeFixtureRepo, makeTempHome } from './fixtures';

export interface SessionApiHome {
  options: Omit<ReviewApiOptions, 'runner'>;
  repoPath: string;
  prUrl: string;
  close: () => void;
}

export async function makeSessionApiHome(): Promise<SessionApiHome> {
  const { tmp, home, root, remove } = makeTempHome();
  const github = fakeGitHub({ prs: [fakePr({ number: 7 })] });
  const fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 7);
  const db = openDb(home);
  return {
    options: { db, exec, github, home, now: () => new Date() },
    repoPath: fixture.path,
    prUrl: 'https://github.com/acme/widgets/pull/7',
    close: () => {
      db.close();
      remove();
    },
  };
}
