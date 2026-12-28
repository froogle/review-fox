import { basename, isAbsolute, resolve } from 'node:path';

import { errorMessage } from '../../shared/errors';
import { createRunner, type Run } from './runLifecycle';
import type { AgentInput, AgentRunner, AgentSpec, Usage } from './runner';
import type { AgentProcess, SpawnAgent } from './spawn';

export interface CommandRunnerOptions {
  command: string;
  spawn: SpawnAgent;
  env: Record<string, string | undefined>;
  provider?: string;
}

const ZERO_USAGE: Usage = {
  inputTokens: 0,
  freshInputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  numTurns: 0,
  costUsd: null,
};
const STDOUT_KEPT = 1024 * 1024;
const TRANSCRIPT_KEPT = 64 * 1024;
const CUT_MARKER = '…(cut)';

type ToolOptions = Omit<CommandRunnerOptions, 'command'>;

export function createCommandRunner(opts: CommandRunnerOptions): AgentRunner {
  const [program = '', ...args] = opts.command.trim().split(/\s+/);
  if (program.includes('/') && !isAbsolute(program))
    throw new Error(`The command's path must be absolute: ${program}`);
  return toolRunner(program, args, {
    ...opts,
    provider: opts.provider ?? commandProvider(opts.command),
  });
}

function toolRunner(program: string, args: string[], opts: ToolOptions): AgentRunner {
  const provider = opts.provider ?? basename(program);
  const launch = (spec: AgentSpec, input: AgentInput, run: Run) => {
    let child: AgentProcess;
    try {
      child = opts.spawn(program, args, {
        cwd: input.cwd,
        env: opts.env,
        stdin: commandPrompt(spec, input),
      });
    } catch (e) {
      run.fail(`Could not start ${provider}: ${errorMessage(e)}`);
      return;
    }
    watch(child, provider, run);
  };
  return { ...createRunner(launch, provider), modelFor: () => null };
}

function watch(child: AgentProcess, provider: string, run: Run) {
  let exited = false;
  run.onEnd((status) => status === 'error' && !exited && child.kill('SIGTERM'));
  run.push({ type: 'status', status: 'working' });

  const stdout = tailKeeper(STDOUT_KEPT);
  let stderrTail = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', stdout.add);
  child.stderr.on('data', (d: Buffer) => (stderrTail = (stderrTail + d.toString()).slice(-2000)));

  child.onError((err) => {
    exited = true;
    run.fail(`Could not start ${provider}: ${err.message}`);
  });
  child.onClose((code, signal) => {
    exited = true;
    if (run.finished) return;
    if (code === 0) {
      finishWithAnswer(stdout.text(), run);
      return;
    }
    const how = signal ?? `code ${String(code)}`;
    const tail = stderrTail.trim().split('\n').slice(-3).join('\n');
    run.fail(`${provider} exited (${how}) without a result${tail === '' ? '' : ': ' + tail}`);
  });
}

function tailKeeper(kept: number) {
  let chunks: string[] = [];
  let length = 0;
  const text = () => chunks.join('').slice(-kept);
  const add = (chunk: string) => {
    chunks.push(chunk);
    length += chunk.length;
    if (length <= 2 * kept) return;
    chunks = [text()];
    length = kept;
  };
  return { add, text };
}

function finishWithAnswer(stdout: string, run: Run) {
  run.push({ type: 'transcript', entry: { kind: 'text', text: transcriptText(stdout) } });
  const output = readAnswer(stdout);
  if (output === undefined) {
    run.fail("The tool's answer is not JSON");
    return;
  }
  const why = run.schemaErrors(output);
  if (why !== null) {
    run.fail(`Output does not match the schema: ${why}`);
    return;
  }
  run.succeed(output, ZERO_USAGE, null);
}

function transcriptText(stdout: string): string {
  return stdout.length > TRANSCRIPT_KEPT ? CUT_MARKER + stdout.slice(-TRANSCRIPT_KEPT) : stdout;
}

export function commandProvider(command: string): string {
  const [program = ''] = command.trim().split(/\s+/, 1);
  return basename(program);
}

export function commandPrompt(spec: AgentSpec, input: AgentInput): string {
  return [
    spec.systemPrompt,
    input.prompt,
    'Answer with only one JSON value that matches this JSON Schema:',
    JSON.stringify(spec.outputSchema),
  ].join('\n\n');
}

export function readAnswer(stdout: string): unknown {
  const block = lastFencedBlock(stdout);
  return parseJson(stdout.trim()) ?? (block === undefined ? undefined : parseJson(block));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function lastFencedBlock(text: string): string | undefined {
  let open: string[] | undefined;
  let last: string | undefined;
  for (const line of text.split('\n')) {
    if (open === undefined) {
      if (/^```\w*$/.test(line)) open = [];
    } else if (line === '```') {
      last = open.join('\n');
      open = undefined;
    } else {
      open.push(line);
    }
  }
  return last;
}

export function commandRunnerFromEnv(
  env: Record<string, string | undefined>,
  spawn: SpawnAgent,
  startDir: string,
): AgentRunner | null {
  const command = env['REVIEW_FOX_AGENT_COMMAND']?.trim() ?? '';
  if (command === '') return null;
  const [program = '', ...args] = command.split(/\s+/);
  const absolute =
    program.includes('/') && !isAbsolute(program) ? resolve(startDir, program) : program;
  const provider = env['REVIEW_FOX_AGENT_NAME']?.trim() ?? '';
  return toolRunner(absolute, args, { spawn, env, ...(provider !== '' && { provider }) });
}
