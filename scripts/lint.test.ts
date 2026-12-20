import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { executable } from './testing/releaseClone';

const realFile = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const FINDINGS = 2;

let repo: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });

const write = (file: string, text: string) => writeFileSync(join(repo, file), text);

function commitAll(message: string) {
  git('add', '-A');
  git('commit', '-q', '-m', message);
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'review-fox-lint-'));
  for (const dir of ['scripts/lintChecks', 'node_modules/.bin', 'web']) {
    mkdirSync(join(repo, dir), { recursive: true });
  }
  copyFileSync(realFile('./lint.mjs'), join(repo, 'scripts/lint.mjs'));
  copyFileSync(
    realFile('./lintChecks/noComments.mjs'),
    join(repo, 'scripts/lintChecks/noComments.mjs'),
  );
  symlinkSync(
    realFile('../node_modules/typescript-eslint'),
    join(repo, 'node_modules/typescript-eslint'),
  );
  executable(
    join(repo, 'node_modules/.bin/prettier'),
    '#!/bin/sh\nexit "${STUB_PRETTIER_EXIT:-0}"\n',
  );
  executable(join(repo, 'node_modules/.bin/eslint'), '#!/bin/sh\nexit "${STUB_ESLINT_EXIT:-0}"\n');
  write('.gitignore', 'node_modules\n');
  write('web/a.ts', 'export const a = 1;\n');
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  commitAll('base');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

function lint({
  base = 'HEAD',
  env = {},
}: { base?: string | null; env?: Record<string, string> } = {}) {
  const res = spawnSync('node', ['scripts/lint.mjs', ...(base === null ? [] : [base])], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { status: res.status, output: res.stdout + res.stderr };
}

describe('the lint harness', () => {
  it('exits 0 when the changed files are clean', () => {
    write('web/a.ts', 'export const a = 2;\n');

    const { status, output } = lint();

    expect(status).toBe(0);
    expect(output).toContain('lint: clean');
  });

  describe('flags a comment on a changed line', () => {
    it.each([
      ['a line comment', 'export const a = 1;\n// why\n'],
      ['a block comment', 'export const a = 1;\n/* why */\n'],
    ])('%s', (_, text) => {
      write('web/a.ts', text);

      const { status, output } = lint();

      expect(status).toBe(FINDINGS);
      expect(output).toContain('web/a.ts:2: comment in code');
    });

    it('in a new file', () => {
      write('web/b.ts', '// why\nexport const b = 1;\n');

      const { status, output } = lint();

      expect(status).toBe(FINDINGS);
      expect(output).toContain('web/b.ts:1: comment in code');
    });
  });

  it('leaves a comment alone on a line that did not change', () => {
    write('web/a.ts', '// old\nexport const a = 1;\n');
    commitAll('old comment');
    write('web/a.ts', '// old\nexport const a = 2;\n');

    expect(lint().status).toBe(0);
  });

  it('ignores // in strings, template literals and URLs', () => {
    write(
      'web/a.ts',
      [
        "export const a = 'a // b';",
        'export const b = `c // ${a} /* d */`;',
        "export const url = 'https://example.com/x';",
        '',
      ].join('\n'),
    );

    expect(lint().status).toBe(0);
  });

  it('allows tool directives', () => {
    write(
      'web/a.ts',
      [
        '// eslint-disable-next-line no-console -- the harness prints its report',
        'console.log(1);',
        '// @ts-expect-error the stub has no types',
        'export const a: number = "x";',
        '// prettier-ignore',
        'export const b = [1,2];',
        '',
      ].join('\n'),
    );

    expect(lint().status).toBe(0);
  });

  it('counts committed changes since the merge-base with main when no base is given', () => {
    git('checkout', '-q', '-b', 'topic');
    write('web/a.ts', 'export const a = 1;\n// why\n');
    commitAll('comment');

    const { status, output } = lint({ base: null });

    expect(status).toBe(FINDINGS);
    expect(output).toContain('web/a.ts:2: comment in code');
  });

  it.each([['prettier'], ['eslint']])('exits 2 when %s reports problems (its exit 1)', (tool) => {
    write('web/a.ts', 'export const a = 2;\n');

    const { status, output } = lint({ env: { [`STUB_${tool.toUpperCase()}_EXIT`]: '1' } });

    expect(status).toBe(FINDINGS);
    expect(output).toContain(`${tool} reported problems`);
  });

  describe('says it broke, not that it found problems', () => {
    it.each([['prettier'], ['eslint']])('when %s crashes (its exit 2)', (tool) => {
      write('web/a.ts', 'export const a = 2;\n');

      const { status, output } = lint({ env: { [`STUB_${tool.toUpperCase()}_EXIT`]: '2' } });

      expect([0, FINDINGS]).not.toContain(status);
      expect(output).toContain(`lint harness broke: ${tool} failed to run (exit 2)`);
    });

    it('when the base does not exist', () => {
      const { status, output } = lint({ base: 'no-such-commit' });

      expect([0, FINDINGS]).not.toContain(status);
      expect(output).toContain('lint harness broke');
    });
  });
});
