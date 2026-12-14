import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { executable, makeReleaseClone, type ReleaseClone } from './testing/releaseClone';

// bin/review-fox, run as a subprocess in a throwaway release clone (testing/releaseClone.ts). Its
// tags hold this tree's launcher too, so the clone runs the working-tree scripts, never the real
// checkout. The server is a stub tsx at <clone>/node_modules/.bin/tsx (the launcher calls it by
// path) that exits STUB_FIRST_EXIT (default 75: "apply the update") the first time and 0 after;
// vite is a stub there too; npm and gh are stubs on PATH.

const launcher = fileURLToPath(new URL('../bin/review-fox', import.meta.url));

let tmp: string;
let rbHome: string;
let repo: ReleaseClone;

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'review-fox-launcher-'));
  // A quote in the home path: every result assertion also checks the JSON escaping.
  rbHome = join(tmp, 'rb "home"');
  repo = await makeReleaseClone(tmp, rbHome, (seed) => {
    for (const dir of ['bin', 'web', 'shared']) mkdirSync(join(seed, dir));
    // Real paths for the launcher's rebuild check (`find web shared vite.config.ts package-lock.json`).
    for (const file of ['web/.keep', 'shared/.keep', 'vite.config.ts', 'package-lock.json'])
      writeFileSync(join(seed, file), '');
    copyFileSync(launcher, join(seed, 'bin', 'review-fox'));
    chmodSync(join(seed, 'bin', 'review-fox'), 0o755);
  });

  // Each stub counts its calls, logs them, and fails or sleeps as the test asks.
  const { stubs, modules, count } = repo;
  executable(join(stubs, 'gh'), '#!/bin/sh\necho "gh $*" >> "$STUB_LOG"\nexit 1\n');
  // Like the real npm ci: it empties node_modules first, then installs (a copy of the template in
  // tmp, with a marker naming the call) or fails, leaving node_modules empty.
  executable(
    join(stubs, 'npm'),
    `#!/bin/sh\necho "npm $*" >> "$STUB_LOG"\n${count('npm')}` +
      'rm -rf node_modules && mkdir node_modules\n' +
      '[ "$n" = 1 ] && [ -n "$STUB_NPM_SLEEP" ] && sleep "$STUB_NPM_SLEEP"\n' +
      'if [ "$n" -le "${STUB_NPM_FAILS:-0}" ]; then echo "npm ERR! stub failure" >&2; exit 1; fi\n' +
      'echo "added 0 packages"\n' +
      `cp -R "${modules}/." node_modules/ && echo "npm ci #$n" > node_modules/.marker\n`,
  );
  executable(
    join(modules, '.bin', 'tsx'),
    `#!/bin/sh\necho "tsx $* launcher=$REVIEW_FOX_LAUNCHER" >> "$STUB_LOG"\n${count('tsx')}` +
      // On call STUB_SIG_CALL the server is a Node process, like the real one: a Node signal
      // handler works even though bash starts a background job with SIGINT ignored.
      '[ "$n" = "${STUB_SIG_CALL:-0}" ] && exec node "$STUB_SERVER_JS"\n' +
      // STUB_FIRST_RM_MODULES: the install was already broken, so there is nothing to set aside.
      '[ "$n" = 1 ] && [ -n "$STUB_FIRST_RM_MODULES" ] && rm -rf node_modules\n' +
      'if [ "$n" = 1 ]; then exit "${STUB_FIRST_EXIT:-75}"; fi\n',
  );
  // That server logs each INT/TERM, exits STUB_SIG_EXIT after STUB_SIG_DELAY s, and exits 1 on
  // a second signal.
  writeFileSync(
    join(tmp, 'server.js'),
    `const fs = require('node:fs'); const log = (s) => fs.appendFileSync(process.env.STUB_LOG, s + '\\n');
let got = 0;
const on = (sig) => { got++; log('server got ' + sig + ' #' + got); if (got >= 2) process.exit(1);
  setTimeout(() => process.exit(Number(process.env.STUB_SIG_EXIT ?? 0)), Number(process.env.STUB_SIG_DELAY ?? 0.6) * 1000); };
process.on('SIGINT', () => on('INT')); process.on('SIGTERM', () => on('TERM'));
log('server started'); setInterval(() => {}, 1000);\n`,
  );
  repo.installModules();
  mkdirSync(rbHome);
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const env = (over: Record<string, string> = {}) => ({
  PATH: `${join(tmp, 'stubs')}:${process.env['PATH'] ?? ''}`,
  HOME: join(tmp, 'home'),
  REVIEW_FOX_HOME: rbHome,
  GIT_CONFIG_GLOBAL: join(tmp, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  STUB_LOG: repo.stubLog,
  STUB_SERVER_JS: join(tmp, 'server.js'),
  ...over,
});

function launch({
  args = ['--port', '4567'],
  env: over = {},
}: { args?: string[]; env?: Record<string, string> } = {}) {
  const res = spawnSync(join(repo.clone, 'bin', 'review-fox'), args, {
    cwd: tmp,
    encoding: 'utf8',
    env: env(over),
    timeout: 20_000, // a looping launcher fails the test instead of hanging the suite
  });
  expect(res.error).toBeUndefined();
  return { status: res.status, output: `${res.stdout}${res.stderr}` };
}

const setTarget = (target: string) => writeFileSync(join(rbHome, 'update-target'), `${target}\n`);
const result = (): unknown => JSON.parse(readFileSync(join(rbHome, 'update-result.json'), 'utf8'));

// The launcher started from Node, so it begins with SIGINT at its default (a bash `&` would start
// it with SIGINT ignored, and its trap would prove nothing). `detached` makes it lead its own
// process group, as a terminal's foreground job does.
function launchAsync(over: Record<string, string> = {}) {
  const child = spawn(join(repo.clone, 'bin', 'review-fox'), ['--port', '4567'], {
    cwd: tmp,
    env: env(over),
    detached: true,
    stdio: 'ignore',
  });
  const done = new Promise<{ code: number | null; signal: string | null }>((res) =>
    child.on('exit', (code, signal) => res({ code, signal })),
  );
  return { child, done };
}
async function until(pred: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timeout; log:\n' + repo.stubCalls().join('\n'));
    await new Promise((r) => setTimeout(r, 25));
  }
}
const has = (s: string) => () => repo.stubCalls().some((l) => l.includes(s));
const gotCount = (sig: string) =>
  repo.stubCalls().filter((l) => l.startsWith(`server got ${sig}`)).length;

describe('bin/review-fox: the update loop', () => {
  it('on exit 75 applies the update, records success and restarts with --no-open', async () => {
    setTarget('v0.2.0');

    const { status } = launch();

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.2.0');
    expect(result()).toEqual({ status: 'succeeded', version: '0.2.0' });
    expect(existsSync(join(rbHome, 'update-target'))).toBe(false);
    expect(repo.stubCalls()).toEqual([
      'vite build --logLevel warn',
      'tsx server/main.ts --port 4567 launcher=1',
      'npm ci --no-audit --no-fund',
      'vite build --logLevel warn',
      'tsx server/main.ts --port 4567 --no-open launcher=1',
    ]);
    expect(repo.marker()).toBe('npm ci #1');
    expect(repo.leftovers()).toEqual([]);
    expect(await repo.porcelain()).toBe('');
  });

  it('rolls back to the previous release when update.sh fails after moving HEAD', async () => {
    setTarget('v0.2.0');

    const { status } = launch({ env: { STUB_NPM_FAILS: '1' } });

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(result()).toEqual({
      status: 'failed',
      version: '0.2.0',
      log: join(rbHome, 'update.log'),
    });
    // update.sh's own output, then the rollback's, in the one log.
    expect(repo.updateLog()).toMatch(
      /Updating to v0\.2\.0[\s\S]*npm ERR! stub failure[\s\S]*Restoring the previous dependencies/,
    );
    // One npm call, and it failed (offline, cold cache): going back needs no network. The
    // restarted server runs from the dependencies update.sh set aside, not from a reinstall.
    expect(repo.stubCalls()).toEqual([
      'vite build --logLevel warn',
      'tsx server/main.ts --port 4567 launcher=1',
      'npm ci --no-audit --no-fund',
      'vite build --logLevel warn',
      'tsx server/main.ts --port 4567 --no-open launcher=1',
    ]);
    expect(repo.marker()).toBe('original');
    expect(repo.leftovers()).toEqual([]);
    expect(await repo.porcelain()).toBe('');
  });

  it('goes back without npm when the build fails after a successful install', async () => {
    setTarget('v0.2.0');

    // vite call 1 is the startup build, call 2 update.sh's.
    const { status } = launch({ env: { STUB_VITE_FAIL_AT: '2' } });

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(result()).toMatchObject({ status: 'failed', version: '0.2.0' });
    expect(repo.stubCalls().filter((c) => c.startsWith('npm '))).toHaveLength(1);
    expect(repo.marker()).toBe('original');
    expect(repo.stubCalls().at(-1)).toBe('tsx server/main.ts --port 4567 --no-open launcher=1');
    expect(repo.leftovers()).toEqual([]);
  });

  it('falls back to npm ci when there was nothing to set aside', async () => {
    setTarget('v0.2.0');

    const { status } = launch({ env: { STUB_FIRST_RM_MODULES: '1', STUB_NPM_FAILS: '1' } });

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(result()).toMatchObject({ status: 'failed', version: '0.2.0' });
    expect(repo.stubCalls().filter((c) => c.startsWith('npm '))).toEqual([
      'npm ci --no-audit --no-fund',
      'npm ci --no-audit --no-fund',
    ]);
    expect(repo.marker()).toBe('npm ci #2');
    expect(repo.stubCalls().at(-1)).toBe('tsx server/main.ts --port 4567 --no-open launcher=1');
  });

  it('never restores a copy left by an earlier update', async () => {
    setTarget('v0.2.0');
    mkdirSync(join(repo.clone, '.update-backup', 'node_modules'), { recursive: true });
    writeFileSync(join(repo.clone, '.update-backup', 'node_modules', '.marker'), 'stale\n');

    const { status } = launch({ env: { STUB_NPM_FAILS: '1' } });

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(repo.marker()).toBe('original');
    expect(repo.leftovers()).toEqual([]);
  });

  it("doesn't reinstall when update.sh failed before moving HEAD", async () => {
    setTarget('v9.9.9'); // a release tag in form, but no such tag

    const { status } = launch();

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(result()).toEqual({
      status: 'failed',
      version: '9.9.9',
      log: join(rbHome, 'update.log'),
    });
    expect(repo.updateLog()).toContain('no such tag: v9.9.9');
    expect(repo.stubCalls()).toEqual([
      'vite build --logLevel warn',
      'tsx server/main.ts --port 4567 launcher=1',
      'tsx server/main.ts --port 4567 --no-open launcher=1',
    ]);
    expect(repo.marker()).toBe('original');
  });

  it('stops, pointing at the log, when going back fails too', () => {
    setTarget('v0.2.0');

    // update.sh's install fails, then the rollback's build (vite call 1 is the startup build).
    const { status, output } = launch({ env: { STUB_NPM_FAILS: '1', STUB_VITE_FAIL_AT: '2' } });

    expect(status).not.toBe(0);
    expect(output).toContain(`see ${join(rbHome, 'update.log')}`);
    expect(repo.stubCalls().filter((c) => c.startsWith('tsx'))).toHaveLength(1);
    expect(existsSync(join(rbHome, 'update-result.json'))).toBe(false);
  });

  it.each([
    ['missing', null],
    ['not a release tag', 'main'],
  ])('records a failure and restarts as it was when update-target is %s', async (_, target) => {
    if (target !== null) setTarget(target);

    const { status } = launch();

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(result()).toEqual({ status: 'failed', version: '', log: join(rbHome, 'update.log') });
    expect(repo.updateLog()).toContain('invalid update target');
    expect(existsSync(join(rbHome, 'update-target'))).toBe(false);
    expect(repo.stubCalls()).toEqual([
      'vite build --logLevel warn',
      'tsx server/main.ts --port 4567 launcher=1',
      'tsx server/main.ts --port 4567 --no-open launcher=1',
    ]);
  });

  it('passes any other exit code straight through', async () => {
    setTarget('v0.2.0');

    const { status } = launch({ env: { STUB_FIRST_EXIT: '3' } });

    expect(status).toBe(3);
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(repo.stubCalls()).toEqual([
      'vite build --logLevel warn',
      'tsx server/main.ts --port 4567 launcher=1',
    ]);
    expect(existsSync(join(rbHome, 'update-result.json'))).toBe(false);
  });
});

describe('bin/review-fox: behaviour without an update', () => {
  // The UI is built and newer than its sources, as after a first start.
  const built = () => {
    mkdirSync(join(repo.clone, 'web', 'dist'), { recursive: true });
    writeFileSync(join(repo.clone, 'web', 'dist', 'index.html'), 'built\n');
  };

  it('passes --help to the server without building', () => {
    const { status } = launch({ args: ['--help'], env: { STUB_FIRST_EXIT: '0' } });

    expect(status).toBe(0);
    expect(repo.stubCalls()).toEqual(['tsx server/main.ts --help launcher=1']);
  });

  it('skips the build when the UI is up to date, and --rebuild forces it without passing it on', () => {
    built();
    launch({ env: { STUB_FIRST_EXIT: '0' } });
    expect(repo.stubCalls()).toEqual(['tsx server/main.ts --port 4567 launcher=1']);

    writeFileSync(repo.stubLog, '');
    launch({ args: ['--rebuild', '--port', '4567'], env: { STUB_FIRST_EXIT: '0' } });
    expect(repo.stubCalls()).toEqual([
      'vite build --logLevel warn',
      'tsx server/main.ts --port 4567 launcher=1',
    ]);
  });

  it('stops with the install hint when dependencies are missing', () => {
    rmSync(join(repo.clone, 'node_modules', '.bin', 'tsx'));

    const { status, output } = launch();

    expect(status).toBe(1);
    expect(output).toContain('dependencies missing');
    expect(output).toContain('run scripts/install.sh');
  });
});

describe('bin/review-fox: signals', () => {
  it('forwards SIGTERM to the server and returns its exit code', async () => {
    const l = launchAsync({ STUB_SIG_CALL: '1' });
    await until(has('server started'));

    process.kill(l.child.pid ?? 0, 'SIGTERM');

    expect((await l.done).code).toBe(0);
    expect(gotCount('TERM')).toBe(1);
  });

  it('on Ctrl-C during an update, goes back to the previous release and restarts', async () => {
    setTarget('v0.2.0');
    const l = launchAsync({ STUB_NPM_SLEEP: '3' });
    await until(has('npm ci --no-audit --no-fund')); // update.sh's install, after its checkout

    process.kill(-(l.child.pid ?? 0), 'SIGINT'); // the whole process group, as a terminal sends it

    expect((await l.done).code).toBe(0);
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(result()).toMatchObject({ status: 'failed', version: '0.2.0' });
    expect(repo.stubCalls().at(-1)).toBe('tsx server/main.ts --port 4567 --no-open launcher=1');
    expect(repo.marker()).toBe('original');
  });

  it("on Ctrl-C while the server runs, the server gets it once and its exit code is the launcher's", async () => {
    const l = launchAsync({ STUB_SIG_CALL: '1' });
    await until(has('server started'));
    process.kill(-(l.child.pid ?? 0), 'SIGINT');
    const r = await l.done;
    expect(gotCount('INT')).toBe(1);
    expect(r).toEqual({ code: 0, signal: null });
  }, 20_000);

  it('keeps waiting for the server through a second signal while it shuts down', async () => {
    const l = launchAsync({ STUB_SIG_CALL: '1', STUB_SIG_EXIT: '7', STUB_SIG_DELAY: '2' });
    await until(has('server started'));
    process.kill(l.child.pid ?? 0, 'SIGTERM');
    await until(has('server got TERM'));
    await new Promise((r) => setTimeout(r, 400));
    process.kill(l.child.pid ?? 0, 'SIGINT'); // launcher only: trapped no-op, not forwarded
    const r = await l.done;
    expect(r.code).toBe(7);
    expect(gotCount('INT')).toBe(0);
  }, 30_000);
});
