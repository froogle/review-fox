import {
  appendFileSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type Exec, exec } from '../infra/exec';
import { fakeGitHub } from '../testing/fakeGitHub';
import { type FixtureOptions, lines, makeFixtureRepo, makeTempHome } from '../testing/fixtures';
import { openTestSession } from '../testing/testApp';
import { type DiffRange, listChangedFiles, listChangedPaths, readHeadFile } from './diff';

let tmp: string;
let home: string;
let root: string;
let removeTmp: () => void;

beforeEach(() => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
});

afterEach(() => {
  removeTmp();
});

// Opens a session on a fixture PR and returns the app plus the session id.
async function openSession(fixtureOpts?: FixtureOptions) {
  const fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 7, fixtureOpts);
  const { app, session } = await openTestSession(
    { home, roots: [root], github: fakeGitHub() },
    fixture.path,
  );
  return { app, id: session.id, fixture };
}

describe('GET /api/sessions/:id/files', () => {
  it('lists an added file with its counts and hunks', async () => {
    const { app, id } = await openSession();

    const res = await app.inject({ method: 'GET', url: `/api/sessions/${id}/files` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        path: 'feature.ts',
        oldPath: null,
        status: 'added',
        additions: 1,
        deletions: 0,
        binary: false,
        hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1 }],
      },
    ]);
    await app.close();
  });

  it('reports modified, deleted, renamed and binary files, diffing base..head only', async () => {
    const { app, id } = await openSession({
      baseFiles: {
        'src/long.txt': lines(20),
        'gone.txt': 'bye\n',
        'old/name.txt': lines(10, 'keep'),
      },
      pr: (seed) => {
        // Change lines 2 and 17 of 20: two hunks with 3 lines of context.
        writeFileSync(
          join(seed, 'src/long.txt'),
          lines(20).replace('line 2\n', 'LINE 2\n').replace('line 17\n', 'LINE 17\nextra\n'),
        );
        unlinkSync(join(seed, 'gone.txt'));
        mkdirSync(join(seed, 'new'));
        renameSync(join(seed, 'old/name.txt'), join(seed, 'new/name.txt'));
        writeFileSync(join(seed, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0, 3]));
      },
    });

    const res = await app.inject({ method: 'GET', url: `/api/sessions/${id}/files` });

    expect(res.statusCode).toBe(200);
    // later.md (added on main after the PR branched) must not appear.
    expect(res.json()).toEqual([
      {
        path: 'gone.txt',
        oldPath: null,
        status: 'deleted',
        additions: 0,
        deletions: 1,
        binary: false,
        hunks: [{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0 }],
      },
      {
        path: 'logo.png',
        oldPath: null,
        status: 'added',
        additions: 0,
        deletions: 0,
        binary: true,
        hunks: [],
      },
      {
        path: 'new/name.txt',
        oldPath: 'old/name.txt',
        status: 'renamed',
        additions: 0,
        deletions: 0,
        binary: false,
        hunks: [],
      },
      {
        path: 'src/long.txt',
        oldPath: null,
        status: 'modified',
        additions: 3,
        deletions: 2,
        binary: false,
        hunks: [
          { oldStart: 1, oldLines: 5, newStart: 1, newLines: 5 },
          { oldStart: 14, oldLines: 7, newStart: 14, newLines: 8 },
        ],
      },
    ]);
    await app.close();
  });

  it('404s for an unknown session', async () => {
    const { app } = await openSession();
    const res = await app.inject({ method: 'GET', url: '/api/sessions/999/files' });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe('a file that changes type (#44)', () => {
  const asLink = (seed: string, path: string, target: string) => {
    unlinkSync(join(seed, path));
    symlinkSync(target, join(seed, path));
  };
  const typeChangeHunks = [
    { oldStart: 1, oldLines: 1, newStart: 0, newLines: 0 },
    { oldStart: 0, oldLines: 0, newStart: 1, newLines: 1 },
  ];
  const appendedHunk = [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4 }];
  const hunksByPath = async (app: Awaited<ReturnType<typeof openSession>>['app'], id: number) =>
    (await app.inject({ method: 'GET', url: `/api/sessions/${id}/files` }))
      .json<{ path: string; hunks: unknown[] }[]>()
      .map((f) => [f.path, f.hunks]);

  it('lists a file turned into a link once, and the file after it keeps its own hunk', async () => {
    const { app, id } = await openSession({
      baseFiles: { 'b.txt': 'x\n', 'c.txt': lines(3) },
      pr: (seed) => {
        asLink(seed, 'b.txt', 'c.txt');
        appendFileSync(join(seed, 'c.txt'), 'line 4\n');
      },
    });

    const res = await app.inject({ method: 'GET', url: `/api/sessions/${id}/files` });

    expect(res.json()).toEqual([
      {
        path: 'b.txt',
        oldPath: null,
        status: 'modified',
        additions: 1,
        deletions: 1,
        binary: false,
        hunks: typeChangeHunks,
      },
      {
        path: 'c.txt',
        oldPath: null,
        status: 'modified',
        additions: 1,
        deletions: 0,
        binary: false,
        hunks: appendedHunk,
      },
    ]);
    await app.close();
  });

  it('gives each file its own hunks when two type changes in a row end the list', async () => {
    const { app, id } = await openSession({
      baseFiles: { 'a.txt': lines(3), 'b.txt': 'x\n', 'c.txt': 'x\n' },
      pr: (seed) => {
        appendFileSync(join(seed, 'a.txt'), 'line 4\n');
        asLink(seed, 'b.txt', 'a.txt');
        asLink(seed, 'c.txt', 'a.txt');
      },
    });

    expect(await hunksByPath(app, id)).toEqual([
      ['a.txt', appendedHunk],
      ['b.txt', typeChangeHunks],
      ['c.txt', typeChangeHunks],
    ]);
    await app.close();
  });

  it('diffs a file turned into a link against the text of its target path', async () => {
    const { app, id } = await openSession({
      baseFiles: { 'b.txt': 'x\n', 'c.txt': lines(3) },
      pr: (seed) => asLink(seed, 'b.txt', 'c.txt'),
    });

    const res = await app.inject({ method: 'GET', url: `/api/sessions/${id}/diff?path=b.txt` });

    expect(res.json()).toEqual({
      path: 'b.txt',
      oldPath: null,
      base: 'x\n',
      head: 'c.txt',
      binary: false,
    });
    await app.close();
  });
});

describe('GET /api/sessions/:id/diff', () => {
  it('returns base and head contents of a modified file', async () => {
    const { app, id } = await openSession({
      baseFiles: { 'a.txt': 'one\n' },
      pr: (seed) => writeFileSync(join(seed, 'a.txt'), 'two\n'),
    });

    const res = await app.inject({ method: 'GET', url: `/api/sessions/${id}/diff?path=a.txt` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      path: 'a.txt',
      oldPath: null,
      base: 'one\n',
      head: 'two\n',
      binary: false,
    });
    await app.close();
  });

  it('gives null for the missing side of added and deleted files, and reads renames from the old path', async () => {
    const { app, id } = await openSession({
      baseFiles: { 'gone.txt': 'bye\n', 'old.txt': lines(10) },
      pr: (seed) => {
        unlinkSync(join(seed, 'gone.txt'));
        renameSync(join(seed, 'old.txt'), join(seed, 'renamed.txt'));
        writeFileSync(join(seed, 'feature.ts'), 'export const x = 1;\n');
      },
    });
    const get = async (path: string) =>
      (
        await app.inject({
          method: 'GET',
          url: `/api/sessions/${id}/diff?path=${encodeURIComponent(path)}`,
        })
      ).json<unknown>();

    expect(await get('feature.ts')).toMatchObject({ base: null, head: 'export const x = 1;\n' });
    expect(await get('gone.txt')).toMatchObject({ base: 'bye\n', head: null });
    expect(await get('renamed.txt')).toMatchObject({
      oldPath: 'old.txt',
      base: lines(10),
      head: lines(10),
    });
    await app.close();
  });

  it('does not send binary contents', async () => {
    const { app, id } = await openSession({
      pr: (seed) => writeFileSync(join(seed, 'logo.png'), Buffer.from([0x89, 0x50, 0, 1])),
    });
    const res = await app.inject({ method: 'GET', url: `/api/sessions/${id}/diff?path=logo.png` });
    expect(res.json()).toEqual({
      path: 'logo.png',
      oldPath: null,
      base: null,
      head: null,
      binary: true,
    });
    await app.close();
  });

  it('404s for a path that is not in the PR', async () => {
    const { app, id } = await openSession();
    const res = await app.inject({ method: 'GET', url: `/api/sessions/${id}/diff?path=README.md` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

// Read-only view of any file at the PR head (spec §8: unchanged diagram nodes, #16).
describe('GET /api/sessions/:id/file', () => {
  const get = (app: Awaited<ReturnType<typeof openSession>>['app'], id: number, path: string) =>
    app.inject({ method: 'GET', url: `/api/sessions/${id}/file?path=${encodeURIComponent(path)}` });

  it('returns a file the PR did not change, as it is at the head', async () => {
    const { app, id } = await openSession({
      baseFiles: { 'src/util.ts': 'export const u = 1;\n' },
    });
    const res = await get(app, id, 'src/util.ts');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      path: 'src/util.ts',
      content: 'export const u = 1;\n',
      binary: false,
    });
    await app.close();
  });

  it('does not send binary contents', async () => {
    const { app, id } = await openSession({
      baseFiles: { 'logo.png': Buffer.from([0x89, 0x50, 0, 1]) },
    });
    expect((await get(app, id, 'logo.png')).json()).toEqual({
      path: 'logo.png',
      content: null,
      binary: true,
    });
    await app.close();
  });

  it('404s for a file that does not exist at the head', async () => {
    const { app, id } = await openSession();
    expect((await get(app, id, 'nope.ts')).statusCode).toBe(404);
    expect((await get(app, id, 'src')).statusCode).toBe(404);
    await app.close();
  });

  it('refuses paths that leave the repo', async () => {
    const { app, id } = await openSession();
    for (const path of ['../secret', '/etc/passwd', 'a/../../b', '', ':README.md']) {
      expect((await get(app, id, path)).statusCode, path).toBe(400);
    }
    await app.close();
  });
});

describe('listChangedPaths', () => {
  it('lists added, deleted, modified and renamed files', async () => {
    const { baseSha, headSha } = await makeFixtureRepo(tmp, join(root, 'widgets'), 7, {
      baseFiles: { 'edited.ts': 'one\n', 'gone.ts': 'bye\n', 'old/name.ts': lines(10) },
      pr: (seed) => {
        writeFileSync(join(seed, 'added.ts'), 'export const x = 1;\n');
        writeFileSync(join(seed, 'edited.ts'), 'two\n');
        unlinkSync(join(seed, 'gone.ts'));
        mkdirSync(join(seed, 'new'));
        renameSync(join(seed, 'old/name.ts'), join(seed, 'new/name.ts'));
      },
    });

    const changed = await listChangedPaths({ exec, cwd: join(tmp, 'seed'), baseSha, headSha });

    expect(changed).toEqual([
      { path: 'added.ts', oldPath: null, status: 'added' },
      { path: 'edited.ts', oldPath: null, status: 'modified' },
      { path: 'gone.ts', oldPath: null, status: 'deleted' },
      { path: 'new/name.ts', oldPath: 'old/name.ts', status: 'renamed' },
    ]);
  });

  it('runs git once, without reading the patch or the line counts', async () => {
    const gitCalls: string[][] = [];
    const recordingExec: Exec = async (_cmd, args) => {
      gitCalls.push(args);
      return { stdout: '', stderr: '' };
    };

    await listChangedPaths({ exec: recordingExec, cwd: '/repo', baseSha: 'base', headSha: 'head' });

    expect(gitCalls).toHaveLength(1);
    expect(gitCalls[0]).toContain('--name-status');
    expect(gitCalls[0]?.join(' ')).not.toMatch(/--unified|--numstat/);
  });

  it('fails when git fails', async () => {
    const failingExec: Exec = () => Promise.reject(new Error('bad object'));

    await expect(
      listChangedPaths({ exec: failingExec, cwd: '/repo', baseSha: 'base', headSha: 'head' }),
    ).rejects.toThrow('bad object');
  });
});

describe('reading git output directly', () => {
  const range = (answer: (args: string[]) => string): DiffRange => ({
    exec: async (_cmd, args) => ({ stdout: answer(args), stderr: '' }),
    cwd: '/repo',
    baseSha: 'b'.repeat(40),
    headSha: 'h'.repeat(40),
  });

  it('refuses diff outputs that do not line up', async () => {
    // --name-status lists a rename without its new path.
    const broken = range((args) => (args.includes('--name-status') ? 'R100\0old.ts' : ''));
    await expect(listChangedFiles(broken)).rejects.toThrow('Unexpected git diff output');
  });

  it('reads a path that is a directory at the head as no file', async () => {
    await expect(
      readHeadFile(
        range(() => 'tree\n'),
        'server',
      ),
    ).resolves.toBeUndefined();
  });
});
