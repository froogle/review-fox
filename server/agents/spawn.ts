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
  opts: { cwd: string; env: Record<string, string | undefined> },
) => AgentProcess;

// Real SpawnAgent: no shell, own process group (so kill reaches claude's children too),
// stdin closed, stdout and stderr kept as separate pipes.
export const spawnAgent: SpawnAgent = (cmd, args, opts) => {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
