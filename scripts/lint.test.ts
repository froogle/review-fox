import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { executable } from './testing/releaseClone';

const realFile = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const FINDINGS = 2;
const TOOLS = ['prettier', 'eslint'];
const stubExit = (tool: string) => `STUB_${tool.toUpperCase()}_EXIT`;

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
  for (const script of [
    'lint.mjs',
    'lintChecks/ast.mjs',
    'lintChecks/noComments.mjs',
    'lintChecks/staleComments.mjs',
    'lintChecks/fetchCallsByHand.mjs',
    'lintChecks/silentCatches.mjs',
    'lintChecks/typeErrors.mjs',
  ]) {
    copyFileSync(realFile(`./${script}`), join(repo, 'scripts', script));
  }
  symlinkSync(
    realFile('../node_modules/typescript-eslint'),
    join(repo, 'node_modules/typescript-eslint'),
  );
  for (const tool of TOOLS) {
    executable(
      join(repo, 'node_modules/.bin', tool),
      `#!/bin/sh\nexit "\${${stubExit(tool)}:-0}"\n`,
    );
  }
  executable(
    join(repo, 'node_modules/.bin/tsc'),
    `#!/bin/sh\nprintf '%s\\n' "$STUB_TSC_OUTPUT"\nexit "\${${stubExit('tsc')}:-0}"\n`,
  );
  write('.gitignore', 'node_modules\n');
  write('web/a.ts', 'export const a = 1;\n');
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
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
    write('web/a.ts', '// old\nexport const a = 1;\nexport const b = 1;\n');
    commitAll('old comment');
    write('web/a.ts', '// old\nexport const a = 1;\nexport const b = 2;\n');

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

  describe('an unchanged comment above code that changed', () => {
    const commented = (comment: string, body: string) =>
      [
        'export const a = 1;',
        '',
        comment,
        'export function f() {',
        '  const x = 1;',
        `  return ${body};`,
        '}',
        '',
      ].join('\n');

    it('is flagged when the code it sits on changed', () => {
      write('web/a.ts', commented('// returns x', 'x'));
      commitAll('old comment');
      write('web/a.ts', commented('// returns x', 'x + 1'));

      const { status, output } = lint();

      expect(status).toBe(FINDINGS);
      expect(output).toContain('web/a.ts:3: comment above code that changed');
      expect(output).toContain('Delete this comment.');
    });

    it('is left alone when only code elsewhere in the file changed', () => {
      write('web/a.ts', commented('// returns x', 'x'));
      commitAll('old comment');
      write('web/a.ts', commented('// returns x', 'x').replace('a = 1', 'a = 2'));

      expect(lint().status).toBe(0);
    });

    it('is left alone when it is a tool directive', () => {
      const directive = '// eslint-disable-next-line func-style -- a declaration reads better here';
      write('web/a.ts', commented(directive, 'x'));
      commitAll('old directive');
      write('web/a.ts', commented(directive, 'x + 1'));

      expect(lint().status).toBe(0);
    });
  });

  describe('a web test reading a fetch mock by hand', () => {
    const scan = "fetchMock.mock.calls.filter(([u]) => u === '/api/x');";

    it('is flagged on a changed line, with the callsTo fix', () => {
      write('web/a.test.ts', `export const posts = ${scan}\n`);

      const { status, output } = lint();

      expect(status).toBe(FINDINGS);
      expect(output).toContain("web/a.test.ts:1: a web test scans a mock's `.mock.calls` by hand");
      expect(output).toContain('callsTo(fetchMock, url, method)');
    });

    it('is left alone on a line that did not change', () => {
      write('web/a.test.ts', `export const posts = ${scan}\nexport const b = 1;\n`);
      commitAll('old scan');
      write('web/a.test.ts', `export const posts = ${scan}\nexport const b = 2;\n`);

      expect(lint().status).toBe(0);
    });

    it('is left alone when the test uses callsTo', () => {
      write('web/a.test.ts', "export const posts = callsTo(fetchMock, '/api/x');\n");

      expect(lint().status).toBe(0);
    });

    it('is left alone outside web tests', () => {
      write('web/fetchCalls.ts', `export const posts = ${scan}\n`);

      expect(lint().status).toBe(0);
    });
  });

  describe('a catch that swallows the error silently', () => {
    const lines = (...code: string[]) => [...code, ''].join('\n');

    it.each([
      ['an empty catch block', 'try { f(); } catch {}'],
      ['a catch that only returns', 'try { f(); } catch { return; }'],
      ['a catch that only returns undefined', 'try { f(); } catch (e) { return undefined; }'],
      ['a catch that only returns null', 'try { f(); } catch { return null; }'],
      ['an empty .catch callback', 'p.catch(() => {});'],
      ['a .catch callback that gives null', 'p.catch(() => null);'],
      ['a .catch function that only returns', 'p.catch(function () { return; });'],
    ])('is flagged: %s', (_, code) => {
      write('web/a.ts', lines('export function g(f: () => void, p: Promise<void>) {', code, '}'));

      const { status, output } = lint();

      expect(status).toBe(FINDINGS);
      expect(output).toContain('web/a.ts:2: catch swallows the error silently');
      expect(output).toContain('.catch(ignoreFailure)');
    });

    it.each([
      ['a catch that uses the error', 'try { f(); } catch (e) { show(e); }'],
      ['a catch that rethrows', 'try { f(); } catch (e) { throw new Error("x", { cause: e }); }'],
      ['a catch that calls a named function', 'try { f(); } catch { ignoreFailure(); }'],
      ['a catch that returns a fallback', 'try { f(); } catch { return false; }'],
      ['a named .catch handler', 'p.catch(ignoreFailure);'],
      ['a .catch callback that uses the error', 'p.catch((e: unknown) => show(e));'],
    ])('is left alone: %s', (_, code) => {
      write('web/a.ts', lines('export function g(f: () => void, p: Promise<void>) {', code, '}'));

      expect(lint().status).toBe(0);
    });

    it('is left alone on lines that did not change', () => {
      write('web/a.ts', lines('try { f(); } catch {}', 'export const a = 1;'));
      commitAll('old catch');
      write('web/a.ts', lines('try { f(); } catch {}', 'export const a = 2;'));

      expect(lint().status).toBe(0);
    });
  });

  describe('a type error', () => {
    const typeError = (line: number) => ({
      [stubExit('tsc')]: '2',
      STUB_TSC_OUTPUT: [
        `web/a.ts(${String(line)},14): error TS2322: Type 'string' is not assignable to type 'number'.`,
        '  The expected type comes from here.',
      ].join('\n'),
    });

    it("is flagged on a changed line, with tsc's message and the fix", () => {
      write('web/a.ts', 'export const a = 1;\nexport const b: number = "b";\n');

      const { status, output } = lint({ env: typeError(2) });

      expect(status).toBe(FINDINGS);
      expect(output).toContain(
        "web/a.ts:2: type error TS2322: Type 'string' is not assignable to type 'number'.\n    The expected type comes from here.",
      );
      expect(output).toContain('Fix: Fix the type error at this line');
      expect(output).not.toContain('this line did not change');
    });

    it('is flagged on a line that did not change, saying an edit elsewhere broke it', () => {
      write('web/a.ts', 'export const a = 1;\nexport const b = 2;\n');

      const { status, output } = lint({ env: typeError(1) });

      expect(status).toBe(FINDINGS);
      expect(output).toContain('web/a.ts:1: type error TS2322');
      expect(output).toContain('this line did not change');
    });

    it('is not reported when tsc passes', () => {
      write('web/a.ts', 'export const a = 2;\n');

      const { status, output } = lint({ env: { STUB_TSC_OUTPUT: '' } });

      expect(status).toBe(0);
      expect(output).not.toContain('type error');
    });
  });

  it('counts committed changes since the merge-base with main when no base is given', () => {
    git('checkout', '-q', '-b', 'topic');
    write('web/a.ts', 'export const a = 1;\n// why\n');
    commitAll('comment');

    const { status, output } = lint({ base: null });

    expect(status).toBe(FINDINGS);
    expect(output).toContain('web/a.ts:2: comment in code');
  });

  it.each(TOOLS)('exits 2 when %s reports problems (its exit 1)', (tool) => {
    write('web/a.ts', 'export const a = 2;\n');

    const { status, output } = lint({ env: { [stubExit(tool)]: '1' } });

    expect(status).toBe(FINDINGS);
    expect(output).toContain(`${tool} reported problems`);
  });

  describe('says it broke, not that it found problems', () => {
    it.each(TOOLS)('when %s crashes (its exit 2)', (tool) => {
      write('web/a.ts', 'export const a = 2;\n');

      const { status, output } = lint({ env: { [stubExit(tool)]: '2' } });

      expect([0, FINDINGS]).not.toContain(status);
      expect(output).toContain(`lint harness broke: ${tool} failed to run (exit 2)`);
    });

    it('when tsc fails with output it cannot read', () => {
      write('web/a.ts', 'export const a = 2;\n');

      const { status, output } = lint({
        env: { [stubExit('tsc')]: '1', STUB_TSC_OUTPUT: 'tsc: out of memory' },
      });

      expect([0, FINDINGS]).not.toContain(status);
      expect(output).toContain(
        'lint harness broke: tsc failed to run (exit 1): tsc: out of memory',
      );
    });

    it('when the base does not exist', () => {
      const { status, output } = lint({ base: 'no-such-commit' });

      expect([0, FINDINGS]).not.toContain(status);
      expect(output).toContain('lint harness broke');
    });
  });
});
