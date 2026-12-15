import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fakeGitHub, fakePr } from '../testing/fakeGitHub';
import { type FixtureRepo, makeFixtureRepo, makeTempHome } from '../testing/fixtures';
import { openTestSession } from '../testing/testApp';

let tmp: string;
let home: string;
let root: string;
let removeTmp: () => void;
let fixture: FixtureRepo;

beforeEach(async () => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
  fixture = await makeFixtureRepo(tmp, join(root, 'widgets'));
});

afterEach(() => {
  removeTmp();
});

// `remoteHead` is what GitHub currently reports as the PR head.
async function openSession(remoteHead: string) {
  const github = fakeGitHub({
    prs: [fakePr({ additions: 1, changedFiles: 1, headSha: remoteHead })],
  });
  const { app, session } = await openTestSession(
    {
      home,
      roots: [root],
      github,
      now: () => new Date('2026-11-28T12:00:00.000Z'),
    },
    fixture.path,
  );
  return { app, github, session };
}

describe('GET /api/sessions/:id/remote-head', () => {
  it('reports unchanged when GitHub head matches the session head', async () => {
    const { app, github, session } = await openSession(fixture.headSha);

    const res = await app.inject({ method: 'GET', url: `/api/sessions/${session.id}/remote-head` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ headSha: fixture.headSha, changed: false });
    expect(github.calls.at(-1)).toEqual({ op: 'pr', args: [fixture.path, 7] });
    await app.close();
  });

  it('returns the new head SHA when the PR has moved, without changing the session', async () => {
    const { app, session } = await openSession('f'.repeat(40));

    const res = await app.inject({ method: 'GET', url: `/api/sessions/${session.id}/remote-head` });

    expect(res.json()).toEqual({ headSha: 'f'.repeat(40), changed: true });
    const after = (
      await app.inject({ method: 'GET', url: `/api/sessions/${session.id}` })
    ).json<unknown>();
    expect(after).toEqual(session);
    await app.close();
  });

  it('404s for an unknown session', async () => {
    const { app } = await openSession(fixture.headSha);
    const res = await app.inject({ method: 'GET', url: '/api/sessions/999/remote-head' });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});
