import type { Exec } from '../infra/exec';
import { isJsonObject, type JsonObject, parseJsonObject } from '../infra/json';
import type { AgentInput } from './runner';

// hc terminals as review-fox uses them: names, labels and status in hc's JSON, ending a left
// over or orphaned terminal, and the `hc run` command that starts one.

// hc names: 1-32 of a-z 0-9 - _
export function terminalName(raw: string): string {
  return raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]/g, '-')
    .slice(0, 32);
}

function labelsOf(terminal: JsonObject | undefined): JsonObject | undefined {
  const labels = terminal?.['labels'];
  return isJsonObject(labels) ? labels : undefined;
}

// The `status` object of an hc terminal (`hc get`) or status event.
export function statusOf(holder: JsonObject | undefined): JsonObject | undefined {
  const status = holder?.['status'];
  return isJsonObject(status) ? status : undefined;
}

function ignoreFailure(): void {
  // Best-effort hc cleanup: the terminal may be gone already, and a failed kill or rm has no remedy here.
}

// Runs an hc command with JSON output.
export const hcCommand =
  (exec: Exec) =>
  (...args: string[]): ReturnType<Exec> =>
    exec('hc', [...args, '--json']);

// The terminal named `name` as `hc get` reports it; undefined if there is none or hc is unavailable.
async function getTerminal(exec: Exec, name: string): Promise<JsonObject | undefined> {
  try {
    return parseJsonObject((await hcCommand(exec)('get', name)).stdout);
  } catch {
    return undefined;
  }
}

async function removeTerminal(exec: Exec, name: string): Promise<void> {
  await hcCommand(exec)('rm', name).catch(ignoreFailure);
}

// Kills the terminal named `name`, then removes it. Callers check first that it is ours.
export async function endTerminal(exec: Exec, name: string): Promise<void> {
  await hcCommand(exec)('kill', name).catch(ignoreFailure);
  await removeTerminal(exec, name);
}

// A live terminal named `name` left over from this worktree (`cwd`; server restart) is ours to
// end; one review-fox did not start there is someone else's.
export async function clearStale(exec: Exec, name: string, cwd: string): Promise<void> {
  const t = await getTerminal(exec, name);
  if (!t) return; // not found, or hc unavailable
  if (t['state'] !== 'live') {
    await removeTerminal(exec, name);
    return;
  }
  if (labelsOf(t)?.['review-fox'] !== '1' || t['cwd'] !== cwd)
    throw new Error(`terminal ${name} is already in use`);
  await endTerminal(exec, name);
}

// Ends and removes the terminal of run `runId` that died with the server, only if it still
// carries that run's labels.
export async function endOrphan(exec: Exec, name: string, runId: string): Promise<void> {
  const t = await getTerminal(exec, name);
  if (!t) return; // gone, or hc unavailable
  const labels = labelsOf(t);
  if (labels?.['review-fox'] !== '1' || labels['review-fox-run'] !== runId) return;
  await (t['state'] === 'live' ? endTerminal(exec, name) : removeTerminal(exec, name));
}

// `hc run` for run `id`'s terminal `name`, in the input's worktree with its labels, running
// `command`.
export function runArgs(name: string, id: string, input: AgentInput, command: string[]): string[] {
  const labels = Object.entries(input.labels ?? {}).flatMap(([k, v]) => ['--label', `${k}=${v}`]);
  return [
    'run',
    '--bg',
    '--json',
    '--name',
    name,
    '--label',
    'review-fox=1',
    '--label',
    `review-fox-run=${id}`,
    ...labels,
    '--no-parent',
    '--no-notify',
    '--cwd',
    input.cwd,
    '--',
    ...command,
  ];
}
