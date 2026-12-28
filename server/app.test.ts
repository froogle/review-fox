import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SessionNotOpen } from './review/api';
import type { Repo } from './settings/repos';
import { makeTempHome } from './testing/fixtures';
import { testApp } from './testing/testApp';

let home: string;
let root: string;
let removeTmp: () => void;

beforeEach(() => {
  ({ home, root, remove: removeTmp } = makeTempHome());
  home = join(home, '.review-fox');
});

afterEach(() => {
  removeTmp();
});

function makeRepo(path: string) {
  mkdirSync(join(path, '.git'), { recursive: true });
}

async function listRepos(app: FastifyInstance) {
  const res = await app.inject({ method: 'GET', url: '/api/repos' });
  expect(res.statusCode).toBe(200);
  return res.json<Repo[]>();
}

describe('GET /api/repos', () => {
  it('lists git repos under the configured roots and skips non-repos', async () => {
    makeRepo(join(root, 'alpha'));
    makeRepo(join(root, 'work', 'beta'));
    mkdirSync(join(root, 'not-a-repo'));
    const app = testApp({ home, roots: [root] });

    const repos = await listRepos(app);

    expect(repos.map((r) => r.path)).toEqual([join(root, 'alpha'), join(root, 'work', 'beta')]);
    expect(repos[0]).toMatchObject({ name: 'alpha', lastOpened: null });
    await app.close();
  });

  it('rescans on every request: a repo added on disk appears and a removed one is gone', async () => {
    makeRepo(join(root, 'alpha'));
    makeRepo(join(root, 'beta'));
    const app = testApp({ home, roots: [root] });
    expect((await listRepos(app)).map((r) => r.name)).toEqual(['alpha', 'beta']);

    makeRepo(join(root, 'gamma'));
    rmSync(join(root, 'alpha'), { recursive: true, force: true });

    expect((await listRepos(app)).map((r) => r.name)).toEqual(['beta', 'gamma']);
    await app.close();
  });
});

describe('POST /api/repos/open', () => {
  it('records last_opened so recently opened repos list first, and persists across restarts', async () => {
    for (const n of ['a', 'b', 'c']) makeRepo(join(root, n));
    const times = ['2026-11-01T10:00:00.000Z', '2026-11-02T10:00:00.000Z'];
    const app = testApp({
      home,
      roots: [root],
      now: () => {
        const time = times.shift();
        if (time === undefined) throw new Error('now() called more often than expected');
        return new Date(time);
      },
    });

    for (const n of ['c', 'b']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/repos/open',
        payload: { path: join(root, n) },
      });
      expect(res.statusCode).toBe(200);
    }
    await app.close();

    const restarted = testApp({ home, roots: [root] });
    const repos = await listRepos(restarted);
    expect(repos.map((r) => [r.name, r.lastOpened])).toEqual([
      ['b', '2026-11-02T10:00:00.000Z'],
      ['c', '2026-11-01T10:00:00.000Z'],
      ['a', null],
    ]);
    await restarted.close();
  });

  it('rejects a path that is not a discovered repo', async () => {
    const app = testApp({ home, roots: [root] });
    const res = await app.inject({
      method: 'POST',
      url: '/api/repos/open',
      payload: { path: '/etc' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe('first run', () => {
  it('creates the app data dir and SQLite database', async () => {
    const app = testApp({ home, roots: [root] });
    await app.ready();
    expect(existsSync(join(home, 'review-fox.db'))).toBe(true);
    await app.close();
  });
});

describe('error answers', () => {
  it('answers a session closed mid-request with 404 and the error message', async () => {
    const app = testApp({ home, roots: [root] });
    app.post('/api/test-closed', () => {
      throw new SessionNotOpen(7);
    });

    const res = await app.inject({ method: 'POST', url: '/api/test-closed' });

    expect(res.statusCode).toBe(404);
    expect(res.json<{ error: string }>()).toEqual({ error: 'Session 7 is not open' });
    await app.close();
  });
});
