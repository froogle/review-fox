import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { exec } from '../infra/exec';
import { type FixtureRepo, makeFixtureRepo, makeTempHome } from '../testing/fixtures';
import { fileAt, gitIn } from './git';

const CONTENT = '\n  indented\n\n';

let fixture: FixtureRepo;
let removeTmp: () => void;

beforeEach(async () => {
  const { tmp, root, remove } = makeTempHome();
  removeTmp = remove;
  fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 7, {
    baseFiles: { 'notes.txt': CONTENT },
  });
});

afterEach(() => {
  removeTmp();
});

it('gives git output as it is, not trimmed', async () => {
  const git = gitIn(exec, fixture.path);

  expect(await git('rev-parse', fixture.baseSha)).toBe(`${fixture.baseSha}\n`);
});

it('fails when git does', async () => {
  await expect(gitIn(exec, fixture.path)('rev-parse', '--verify', 'nowhere')).rejects.toThrow();
});

it('reads a file at a commit whole, blank lines and all', async () => {
  expect(await fileAt(exec, fixture.path, fixture.baseSha, 'notes.txt')).toBe(CONTENT);
});

it('gives null for a file that is not in the commit', async () => {
  expect(await fileAt(exec, fixture.path, fixture.baseSha, 'missing.txt')).toBeNull();
});
