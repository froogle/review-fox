import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runGit } from '../../server/testing/fixtures';

// A throwaway clone of a local "origin" with release tags v0.1.0 and v0.2.0 (the clone starts at
// v0.1.0), for the tests that run the launcher and update.sh as subprocesses. Every tag holds a
// copy of this tree's update.sh, so the clone runs the working-tree script, never the real
// checkout. All stub state lives in tmp: anything in the clone would make update.sh refuse the
// tree as dirty.

const updateScript = fileURLToPath(new URL('../update.sh', import.meta.url));

export const executable = (path: string, body: string): void => {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
};

export interface ReleaseClone {
  clone: string;
  stubLog: string;
  /** Goes on PATH; empty until the test adds its own gh and npm. */
  stubs: string;
  /** The template the npm stub installs from; holds the vite stub. */
  modules: string;
  /** Shell lines for a stub: adds one to its call count and leaves the count in $n. */
  count: (name: string) => string;
  /** Commits, tags and pushes another release. The clone doesn't fetch it. */
  tag: (version: string) => Promise<void>;
  /** Copies `modules` into the clone, marked "original". Call it once `modules` is complete. */
  installModules: () => void;
  stubCalls: () => string[];
  headTag: () => Promise<string>;
  updateLog: () => string;
  /** Which install a node_modules came from (see the npm stubs), or null when there is none. */
  marker: (dir?: string) => string | null;
  leftovers: () => string[];
  porcelain: () => Promise<string>;
}

/** `addToSeed` adds files to the releases, next to the ones every test needs. */
export async function makeReleaseClone(
  tmp: string,
  rbHome: string,
  addToSeed?: (seed: string) => void,
): Promise<ReleaseClone> {
  const origin = join(tmp, 'origin.git');
  const seed = join(tmp, 'seed');
  const clone = join(tmp, 'clone');
  const stubLog = join(tmp, 'stub.log');
  const stubs = join(tmp, 'stubs');
  const modules = join(tmp, 'modules');

  const tag = async (version: string) => {
    writeFileSync(join(seed, 'VERSION'), `${version}\n`);
    await runGit(seed, 'add', '-A');
    await runGit(seed, 'commit', '-m', version);
    await runGit(seed, 'tag', version);
    await runGit(seed, 'push', '--quiet', origin, 'main', '--tags');
  };
  const count = (name: string) => {
    const file = join(tmp, name + '.count');
    return `n=$(cat "${file}" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "${file}"\n`;
  };

  await runGit(tmp, 'init', '--quiet', '--bare', '-b', 'main', origin);
  mkdirSync(join(seed, 'scripts'), { recursive: true });
  await runGit(seed, 'init', '--quiet', '-b', 'main');
  writeFileSync(join(seed, '.gitignore'), 'node_modules/\nweb/dist/\n');
  writeFileSync(join(seed, 'package.json'), '{ "name": "review-fox" }\n');
  copyFileSync(updateScript, join(seed, 'scripts', 'update.sh'));
  chmodSync(join(seed, 'scripts', 'update.sh'), 0o755);
  addToSeed?.(seed);
  await tag('v0.1.0');
  await tag('v0.2.0');
  await runGit(tmp, 'clone', '--quiet', origin, clone);
  await runGit(clone, 'checkout', '--quiet', '--detach', 'v0.1.0');

  mkdirSync(stubs);
  mkdirSync(join(modules, '.bin'), { recursive: true });
  executable(
    join(modules, '.bin', 'vite'),
    `#!/bin/sh\necho "vite $*" >> "$STUB_LOG"\n${count('vite')}` +
      'if [ "$n" = "${STUB_VITE_FAIL_AT:-0}" ]; then echo "vite stub failure" >&2; exit 1; fi\n' +
      'mkdir -p web/dist && echo built > web/dist/index.html\n',
  );
  writeFileSync(join(tmp, 'gitconfig'), '');
  writeFileSync(stubLog, '');

  return {
    clone,
    stubLog,
    stubs,
    modules,
    count,
    tag,
    installModules: () => {
      cpSync(modules, join(clone, 'node_modules'), { recursive: true });
      writeFileSync(join(clone, 'node_modules', '.marker'), 'original\n');
    },
    stubCalls: () => readFileSync(stubLog, 'utf8').trim().split('\n').filter(Boolean),
    headTag: () => runGit(clone, 'describe', '--exact-match', '--tags', 'HEAD'),
    updateLog: () => readFileSync(join(rbHome, 'update.log'), 'utf8'),
    marker: (dir = 'node_modules') => {
      const file = join(clone, dir, '.marker');
      return existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
    },
    leftovers: () => ['.update-backup', '.update-trash'].filter((d) => existsSync(join(clone, d))),
    porcelain: () => runGit(clone, 'status', '--porcelain'),
  };
}
