import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Files from '../infra/files';
import { fakeGitHub, fakePr } from '../testing/fakeGitHub';
import { makeFixtureRepo, waitUntil } from '../testing/fixtures';
import { openTestSession } from '../testing/testApp';

const disk = vi.hoisted(() => ({ hold: undefined as Promise<void> | undefined, held: 0 }));

vi.mock('../infra/files', async (original) => {
  const files = await original<typeof Files>();
  return {
    ...files,
    pathExists: async (path: string) => {
      if (disk.hold) {
        disk.held++;
        await disk.hold;
      }
      return files.pathExists(path);
    },
  };
});

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'review-fox-events-'));
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('session events', () => {
  it('says the session was closed when the close finishes while the stream is connecting', async () => {
    const repo = join(tmp, 'develops', 'widgets');
    await makeFixtureRepo(tmp, repo);
    const { app, session } = await openTestSession(
      {
        home: join(tmp, 'home'),
        roots: [join(tmp, 'develops')],
        github: fakeGitHub({ prs: [fakePr({ number: 7 })] }),
      },
      repo,
    );
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    let release = () => {};
    disk.hold = new Promise<void>((r) => (release = r));
    let connected = false;
    const response = fetch(`${address}/api/sessions/${session.id}/events`).then((r) => {
      connected = true;
      return r;
    });
    await waitUntil(() => disk.held > 0 || connected);
    disk.hold = undefined;

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/close` });
    release();

    const { body } = await response;
    if (!body) throw new Error('no response body');
    const reader = body.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    const reading = (async () => {
      for (let r = await reader.read(); !r.done; r = await reader.read()) text += r.value;
    })();
    await waitUntil(() => text.includes('event: runs\n'));
    await app.close();
    await reading;
    expect(text).toContain('event: closed\n');
  });
});
