import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';

// Called once the child has exited and its output has been read.
export type CloseListener = (code: number | null, signal: NodeJS.Signals | null) => void;

// How the backends start a long-lived child (claude -p, hc events).
export interface AgentProcess {
  stdout: Readable;
  stderr: Readable;
  kill(signal?: NodeJS.Signals): void; // kills the whole process group
  onClose(cb: CloseListener): void;
  onError(cb: (err: Error) => void): void;
}

export type SpawnAgent = (
  cmd: string,
  args: string[],
  // stdin: written to the child, which then sees end of input (at once, without it).
  opts: { cwd: string; env: Record<string, string | undefined>; stdin?: string },
) => AgentProcess;

// Real SpawnAgent: no shell, own process group (so kill reaches claude's children too),
// stdin written then closed, stdout and stderr kept as separate pipes.
export const spawnAgent: SpawnAgent = (cmd, args, opts) => {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // A child that exits before reading it all gives EPIPE here; its close reports the failure.
  child.stdin.on('error', () => undefined);
  child.stdin.end(opts.stdin);
  return {
    stdout: child.stdout,
    stderr: child.stderr,
    kill(signal = 'SIGTERM') {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, signal);
      } catch {
        // already gone
      }
    },
    onClose(cb) {
      child.once('close', cb);
    },
    onError(cb) {
      child.once('error', cb);
    },
  };
};
