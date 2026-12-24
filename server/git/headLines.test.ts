import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { type Exec, exec as realExec } from '../infra/exec';
import { makeFixtureRepo, makeTempHome, runGit } from '../testing/fixtures';
import { keepHeadLines } from './headLines';

let tmp: string;
let removeTmp: () => void;

beforeEach(() => {
  ({ tmp, remove: removeTmp } = makeTempHome());
});

afterEach(() => {
  removeTmp();
});

it('checks every file with one git process, whatever its name, attributes or colour config', async () => {
  const { baseSha, headSha } = await makeFixtureRepo(tmp, join(tmp, 'clone'), 7, {
    pr: async (dir) => {
      writeFileSync(join(dir, 'with space.ts'), 'a\nb');
      writeFileSync(join(dir, '*.ts'), 'a\n');
      writeFileSync(join(dir, 'logo.png'), 'a\0b\n');
      writeFileSync(join(dir, 'empty.ts'), '');
      writeFileSync(join(dir, 'lock.json'), '{}\n');
    },
  });
  const cwd = join(tmp, 'seed');
  writeFileSync(join(cwd, '.gitattributes'), 'lock.json -diff\n');
  await runGit(cwd, 'config', 'color.grep', 'always');
  const calls: string[][] = [];
  const exec: Exec = (cmd, args, opts) => {
    calls.push(args);
    return realExec(cmd, args, opts);
  };
  const range = { exec, cwd, baseSha, headSha };
  const kept = [
    { file: 'with space.ts', line: 2 },
    { file: '*.ts', line: 1 },
    { file: 'README.md', line: 1 },
    { file: 'lock.json', line: 1 },
  ];
  const items = [
    ...kept,
    { file: 'with space.ts', line: 3 },
    { file: 'logo.png', line: 1 },
    { file: 'empty.ts', line: 1 },
    { file: 'missing.ts', line: 1 },
  ];
  expect(await keepHeadLines(range, items, (s) => s.file)).toEqual(kept);
  expect(calls).toHaveLength(1);
  expect(await keepHeadLines(range, [{ file: 'missing.ts', line: 1 }], (s) => s.file)).toEqual([]);
});

it('falls back to a plain grep on git older than 2.40, which has no --attr-source', async () => {
  const { baseSha, headSha } = await makeFixtureRepo(tmp, join(tmp, 'clone'), 7);
  const calls: string[][] = [];
  const exec: Exec = (cmd, args, opts) => {
    calls.push(args);
    return args.some((a) => a.startsWith('--attr-source='))
      ? Promise.reject(Object.assign(new Error('unknown option'), { code: 129 }))
      : realExec(cmd, args, opts);
  };
  const range = { exec, cwd: join(tmp, 'seed'), baseSha, headSha };
  const kept = [{ file: 'feature.ts', line: 1 }];
  expect(
    await keepHeadLines(range, [...kept, { file: 'feature.ts', line: 2 }], (s) => s.file),
  ).toEqual(kept);
  expect(calls).toHaveLength(2);
});
