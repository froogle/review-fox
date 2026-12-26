import { execFile, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ghGitHub } from '../../server/github/ghGitHub';
import type { Exec } from '../../server/infra/exec';
import { demoEnv, makeDemo } from './demoData.mjs';

const execFileAsync = promisify(execFile);

let tmp: string;
let root: string;
let parentEnv: NodeJS.ProcessEnv;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'review-fox-demo-test-'));
  root = join(tmp, 'demo');
  const realGlobal = join(tmp, 'real.gitconfig');
  writeFileSync(
    realGlobal,
    '[user]\n\tname = Real Person\n\temail = real.person@corp.invalid\n' +
      '[commit]\n\tgpgsign = true\n[init]\n\tdefaultBranch = master\n',
  );
  const realXdg = join(tmp, 'real-config');
  mkdirSync(join(realXdg, 'git'), { recursive: true });
  writeFileSync(join(realXdg, 'git', 'config'), '[user]\n\temail = xdg.person@corp.invalid\n');
  vi.stubEnv('GIT_CONFIG_GLOBAL', realGlobal);
  vi.stubEnv('GIT_AUTHOR_EMAIL', 'real@example.com');
  vi.stubEnv('GIT_COMMITTER_EMAIL', 'real@example.com');
  vi.stubEnv('XDG_CONFIG_HOME', realXdg);
  vi.stubEnv('REVIEW_FOX_LAUNCHER', '1');
  parentEnv = { ...process.env };
  env = demoEnv(root, 4319, parentEnv);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

const widgets = () => join(root, 'repos', 'widgets');

const git = async (...args: string[]) =>
  (await execFileAsync('git', args, { cwd: widgets(), env })).stdout.trim();

const execWithEnv: Exec = (cmd, args, opts) => execFileAsync(cmd, args, { cwd: opts?.cwd, env });

const changeKinds = async () =>
  (await execFileAsync('git', ['status', '--porcelain'], { cwd: widgets(), env })).stdout
    .trimEnd()
    .split('\n')
    .map((l) => l.slice(0, 2))
    .toSorted((a, b) => a.localeCompare(b));

const under = (path = '') => path.startsWith(`${root}/`);

describe('makeDemo', () => {
  it('makes a widgets repo on main with one unsigned made-up commit and three uncommitted files, whatever the parent git setup', async () => {
    await makeDemo(root, env);

    expect(await git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(await git('rev-list', '--count', 'HEAD')).toBe('1');
    expect(await git('cat-file', 'commit', 'HEAD')).not.toContain('gpgsig');
    expect(await git('log', '-1', '--format=%an %ae %cn %ce')).toBe(
      'Sam Example sam@example.com Sam Example sam@example.com',
    );
    expect(await changeKinds()).toEqual([' M', ' M', '??']);
  });

  it('wipes what an earlier run left behind', async () => {
    await makeDemo(root, env);
    writeFileSync(join(root, 'leftover.txt'), 'old');
    writeFileSync(join(widgets(), 'stray.txt'), 'old');
    await git(
      '-c',
      'user.name=X',
      '-c',
      'user.email=x@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'extra',
    );

    await makeDemo(root, env);

    expect(readdirSync(root)).not.toContain('leftover.txt');
    expect(await git('rev-list', '--count', 'HEAD')).toBe('1');
    expect(await changeKinds()).toEqual([' M', ' M', '??']);
    expect(await git('status', '--porcelain')).not.toContain('stray.txt');
  });

  it('makes the demo folder readable by its owner only', async () => {
    await makeDemo(root, env);

    expect(statSync(root).mode & 0o777).toBe(0o700);
  });

  it.skipIf(process.getuid?.() === 0)(
    'refuses, naming the folder and writing nothing into it, when the folder cannot be removed',
    async () => {
      mkdirSync(root);
      chmodSync(tmp, 0o500);
      try {
        await expect(makeDemo(root, env)).rejects.toThrow(`cannot remove ${root}`);
      } finally {
        chmodSync(tmp, 0o700);
      }

      expect(readdirSync(root)).toEqual([]);
    },
  );
});

describe('demoEnv', () => {
  it('keeps HOME, config, app data and git settings inside the demo folder', async () => {
    await makeDemo(root, env);

    expect(under(env['HOME'])).toBe(true);
    expect(under(env['XDG_CONFIG_HOME'])).toBe(true);
    expect(under(env['REVIEW_FOX_HOME'])).toBe(true);
    expect((env['REVIEW_FOX_ROOTS'] ?? '').split(':').every(under)).toBe(true);
    expect(env['GIT_CONFIG_NOSYSTEM']).toBe('1');
    expect(
      Object.keys(env)
        .filter((k) => k.startsWith('REVIEW_FOX_'))
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['REVIEW_FOX_HOME', 'REVIEW_FOX_NO_OPEN', 'REVIEW_FOX_ROOTS', 'REVIEW_FOX_RUNNER']);
    expect(Object.keys(env).filter((k) => k.startsWith('GIT_'))).toEqual(['GIT_CONFIG_NOSYSTEM']);
    expect((env['PATH'] ?? '').split(delimiter)[0]).toBe(join(root, 'bin'));
    expect(env).toMatchObject({
      REVIEW_FOX_RUNNER: 'cli',
      REVIEW_FOX_NO_OPEN: '1',
      HOST: '127.0.0.1',
      PORT: '4319',
    });

    const global = spawnSync('git', ['config', '--global', '--list'], {
      cwd: widgets(),
      env,
      encoding: 'utf8',
    });
    expect(global.stdout).toBe('');
  });

  it('passes on only locale, terminal, temp folder and node settings from the parent', () => {
    const kept = {
      LANG: 'en_GB.UTF-8',
      LC_ALL: 'en_GB.UTF-8',
      TERM: 'xterm-256color',
      TMPDIR: '/var/tmp',
      NODE_OPTIONS: '--max-old-space-size=4096',
    };

    const dropped = {
      ANTHROPIC_API_KEY: 'sk-secret',
      GH_TOKEN: 'gh-secret',
      GITHUB_TOKEN: 'github-secret',
      SSH_AUTH_SOCK: '/run/agent.sock',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
      USER: 'real-person',
      NODE_AUTH_TOKEN: 'npm-secret',
    };

    const demo = demoEnv(root, 4319, { ...kept, ...dropped, PATH: '/usr/bin' });

    expect(demo).toMatchObject(kept);
    expect(Object.keys(demo).filter((k) => Object.hasOwn(dropped, k))).toEqual([]);
  });
});

describe('the stubs', () => {
  it('gh answers the app as a made-up GitHub repo with no PRs and no release', async () => {
    await makeDemo(root, env);
    const github = ghGitHub(execWithEnv, join(tmp, 'gh-tmp'));
    const repo = { id: 1, path: widgets(), owner: null, name: null };

    expect(await github.slug(repo)).toBe('example/widgets');
    expect(await github.openPrs(repo, {})).toEqual({ prs: [], total: 0 });
    expect(await github.latestRelease()).toBeNull();
  });

  it('claude is executable, keeps running, and ends on SIGTERM', async () => {
    await makeDemo(root, env);
    const claude = join(root, 'bin', 'claude');

    const child = spawn(claude, ['-p', 'hello'], { env, stdio: 'ignore' });
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();

    child.kill('SIGTERM');
    await exited;
  });
});
