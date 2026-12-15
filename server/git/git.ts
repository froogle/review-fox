import type { Exec } from '../infra/exec';

// Runs git in `cwd` and gives its output untrimmed: `-z` output and file contents must stay whole.
export const gitIn =
  (exec: Exec, cwd: string): ((...args: string[]) => Promise<string>) =>
  async (...args) =>
    (await exec('git', args, { cwd })).stdout;

// A file's contents at commit `sha`, or null when they can't be read (it isn't in that commit).
export const fileAt = (
  exec: Exec,
  cwd: string,
  sha: string,
  path: string,
): Promise<string | null> => gitIn(exec, cwd)('show', `${sha}:${path}`).catch(() => null);
