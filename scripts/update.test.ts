import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { executable, makeReleaseClone, type ReleaseClone } from './testing/releaseClone';

// scripts/update.sh, run as a subprocess in a throwaway release clone (testing/releaseClone.ts).
// gh and npm are stubs on PATH, vite a stub at node_modules/.bin/vite (the script calls it by
// path, as install.sh does). The script acts on its own checkout, so the test runs the clone's
// copy: never the real checkout.

let tmp: string;
let rbHome: string;
let repo: ReleaseClone;

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'review-fox-update-'));
  rbHome = join(tmp, 'rb-home');
  repo = await makeReleaseClone(tmp, rbHome);
  // A tag the clone hasn't fetched yet, with no release.
  await repo.tag('v0.3.0');

  const { stubs, modules, count } = repo;
  executable(
    join(stubs, 'gh'),
    '#!/bin/sh\necho "gh $*" >> "$STUB_LOG"\n[ -n "$STUB_RELEASE" ] || { echo "release not found" >&2; exit 1; }\necho "$STUB_RELEASE"\n',
  );
  // Like the real npm ci: it empties node_modules first, then installs (a copy of the template in
  // tmp, with a marker naming the call) or fails, leaving node_modules empty.
  executable(
    join(stubs, 'npm'),
    `#!/bin/sh\necho "npm $*" >> "$STUB_LOG"\n${count('npm')}` +
      'rm -rf node_modules && mkdir node_modules\necho "added 0 packages"\n' +
      '[ "${STUB_NPM_EXIT:-0}" = 0 ] || exit "$STUB_NPM_EXIT"\n' +
      `cp -R "${modules}/." node_modules/ && echo "npm ci #$n" > node_modules/.marker\n`,
  );
  repo.installModules();
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function update({ args = [], env = {} }: { args?: string[]; env?: Record<string, string> } = {}) {
  const res = spawnSync(join(repo.clone, 'scripts', 'update.sh'), args, {
    cwd: tmp,
    encoding: 'utf8',
    env: {
      PATH: `${join(tmp, 'stubs')}:${process.env['PATH'] ?? ''}`,
      HOME: join(tmp, 'home'),
      REVIEW_FOX_HOME: rbHome,
      GIT_CONFIG_GLOBAL: join(tmp, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      STUB_LOG: repo.stubLog,
      STUB_RELEASE: 'v0.2.0',
      ...env,
    },
  });
  return { status: res.status, output: `${res.stdout}${res.stderr}` };
}

describe('scripts/update.sh', () => {
  it('moves to the latest release from gh, not the newest tag, then installs and builds', async () => {
    const { status } = update();

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.2.0');
    expect(repo.stubCalls()).toEqual([
      'gh release view --repo github.com/froogle/review-fox --json tagName --jq .tagName',
      'npm ci --no-audit --no-fund',
      'vite build --logLevel warn',
    ]);
    expect(repo.marker()).toBe('npm ci #1');
    expect(repo.leftovers()).toEqual([]);
    expect(await repo.porcelain()).toBe('');
  });

  it('asks github.com for the latest release even when GH_HOST names another host', async () => {
    const { status } = update({ env: { GH_HOST: 'ghe.example.invalid' } });

    expect(status).toBe(0);
    expect(repo.stubCalls()[0]).toBe(
      'gh release view --repo github.com/froogle/review-fox --json tagName --jq .tagName',
    );
  });

  it('honours an explicit tag, fetching it first, without asking gh', async () => {
    const { status } = update({ args: ['v0.3.0'] });

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.3.0');
    expect(repo.stubCalls().some((c) => c.startsWith('gh '))).toBe(false);
  });

  it('refuses a dirty checkout, untracked files included, before changing anything', async () => {
    writeFileSync(join(repo.clone, 'notes.txt'), 'mine\n');

    const { status, output } = update();

    expect(status).not.toBe(0);
    expect(output).toContain('has uncommitted or untracked changes');
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(repo.stubCalls()).toEqual([]);
  });

  it('exits non-zero when npm ci fails, without building', async () => {
    const { status } = update({ env: { STUB_NPM_EXIT: '1' } });

    expect(status).not.toBe(0);
    expect(repo.stubCalls().some((c) => c.startsWith('vite '))).toBe(false);
  });

  it('a failed install leaves the previous dependencies set aside, and the tree clean', async () => {
    const { status } = update({ env: { STUB_NPM_EXIT: '1' } });

    expect(status).not.toBe(0);
    expect(await repo.headTag()).toBe('v0.2.0'); // going back is the launcher's job
    expect(repo.marker('.update-backup/node_modules')).toBe('original');
    expect(await repo.porcelain()).toBe('');
  });

  it('a failed build also leaves the previous dependencies set aside', async () => {
    const { status } = update({ env: { STUB_VITE_FAIL_AT: '1' } });

    expect(status).not.toBe(0);
    expect(await repo.headTag()).toBe('v0.2.0');
    expect(repo.marker()).toBe('npm ci #1');
    expect(repo.marker('.update-backup/node_modules')).toBe('original');
    expect(await repo.porcelain()).toBe('');
  });

  it('the next update clears what an unfinished one left behind', async () => {
    update({ env: { STUB_NPM_EXIT: '1' } }); // leaves .update-backup
    mkdirSync(join(repo.clone, '.update-trash', 'node_modules'), { recursive: true });
    writeFileSync(join(repo.clone, '.update-trash', 'node_modules', 'x'), '');

    const { status } = update({ args: ['v0.3.0'] });

    expect(status).toBe(0);
    expect(await repo.headTag()).toBe('v0.3.0');
    expect(repo.marker()).toBe('npm ci #2');
    expect(repo.leftovers()).toEqual([]);
  });

  // The launcher goes back (and restores) only when HEAD moved, so a copy made without moving
  // it would never be put back.
  it('sets nothing aside when the release is already checked out', async () => {
    const { status } = update({ args: ['v0.1.0'], env: { STUB_NPM_EXIT: '1' } });

    expect(status).not.toBe(0);
    expect(await repo.headTag()).toBe('v0.1.0');
    expect(repo.leftovers()).toEqual([]);
  });

  it('exits non-zero when gh has no latest release', async () => {
    const { status, output } = update({ env: { STUB_RELEASE: '' } });

    expect(status).not.toBe(0);
    expect(output).toContain('release not found');
    expect(await repo.headTag()).toBe('v0.1.0');
  });

  it.each([['--force'], ['v1.2'], ['main']])('refuses %s as a tag', async (arg) => {
    const { status, output } = update({ args: [arg] });

    expect(status).not.toBe(0);
    expect(output).toContain(`not a release tag: ${arg}`);
    expect(await repo.headTag()).toBe('v0.1.0');
  });

  it('exits non-zero for a tag that does not exist', async () => {
    const { status, output } = update({ args: ['v9.9.9'] });

    expect(status).not.toBe(0);
    expect(output).toContain('no such tag: v9.9.9');
    expect(await repo.headTag()).toBe('v0.1.0');
  });

  it('writes its output to update.log in the review-fox home, this run only', async () => {
    update({ args: ['v0.3.0'] });
    const { output } = update({ args: ['v0.2.0'] });

    const log = repo.updateLog();
    expect(log).toBe(output);
    expect(log).toContain('v0.2.0');
    expect(log).toContain('added 0 packages');
    expect(log).not.toContain('v0.3.0');
  });
});
