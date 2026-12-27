import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('repeatChangedTests.sh', import.meta.url));

const fakeVitest = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
if [ "$1" = list ]; then
  [ -n "\${FAKE_LIST_ERROR:-}" ] && { echo "$FAKE_LIST_ERROR" >&2; exit 3; }
  cat "$FAKE_LIST"
  exit 0
fi
runs=$(grep -c '^run' "$FAKE_LOG")
[ "$runs" = "\${FAKE_FAIL_ON_RUN:-}" ] && exit 1
exit 0
`;

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'review-fox-repeat-changed-'));
  writeFileSync(join(tmp, 'vitest'), fakeVitest);
  chmodSync(join(tmp, 'vitest'), 0o755);
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function repeat(listed: string[], args: string[], env: Record<string, string> = {}) {
  writeFileSync(join(tmp, 'list.txt'), listed.map((line) => `${line}\n`).join(''));
  const res = spawnSync('bash', [script, 'origin/main', ...args], {
    cwd: tmp,
    encoding: 'utf8',
    env: {
      ...process.env,
      VITEST: join(tmp, 'vitest'),
      FAKE_LOG: join(tmp, 'calls.log'),
      FAKE_LIST: join(tmp, 'list.txt'),
      ...env,
    },
  });
  const log = join(tmp, 'calls.log');
  const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  return {
    status: res.status,
    output: res.stdout + res.stderr,
    calls,
    runs: calls.filter((call) => call.startsWith('run ')),
  };
}

const twoFiles = ['[web] web/a.test.tsx', '[server] server/b.test.ts'];

describe('repeatChangedTests.sh', () => {
  it('asks Vitest for the test files affected since the base', () => {
    const { calls } = repeat([], []);

    expect(calls[0]).toBe('list --changed origin/main --filesOnly');
  });

  it('says so and succeeds without running anything when no test file is affected', () => {
    const { status, output, runs } = repeat([], []);

    expect(output).toContain('No affected test files');
    expect(runs).toEqual([]);
    expect(status).toBe(0);
  });

  it('runs the affected files three times by default, each a separate Vitest run with coverage', () => {
    const { status, runs } = repeat(twoFiles, []);

    expect(runs).toHaveLength(3);
    for (const run of runs) {
      const args = run.split(' ');
      expect(args).toContain('--coverage');
      expect(args).toContain('web/a.test.tsx');
      expect(args).toContain('server/b.test.ts');
      expect(run).not.toContain('[');
    }
    expect(status).toBe(0);
  });

  it('stops at the first failing pass and names it', () => {
    const { status, output, runs } = repeat(twoFiles, [], { FAKE_FAIL_ON_RUN: '2' });

    expect(runs).toHaveLength(2);
    expect(output).toContain('pass 2');
    expect(status).toBe(1);
  });

  it('fails with the listing error, not as "no files", when Vitest cannot list the affected files', () => {
    const { status, output, runs } = repeat([], [], {
      FAKE_LIST_ERROR: 'fatal: no merge base with origin/main',
    });

    expect(output).toContain('fatal: no merge base with origin/main');
    expect(output).not.toContain('No affected test files');
    expect(runs).toEqual([]);
    expect(status).not.toBe(0);
  });

  it('runs as many passes as asked', () => {
    const { status, runs } = repeat(twoFiles, ['1']);

    expect(runs).toHaveLength(1);
    expect(status).toBe(0);
  });
});
