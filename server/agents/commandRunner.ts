import { basename, delimiter, isAbsolute } from 'node:path';

import { errorMessage } from '../../shared/errors';
import { type JsonObject, tryParseJsonObject } from '../infra/json';
import { CLAUDE_CODE, namesClaudeCode } from './claudeCode';
import { createRunner, type Run, watchProcess } from './runLifecycle';
import type { AgentInput, AgentRunner, AgentSpec, Usage } from './runner';
import type { AgentProcess, SpawnAgent } from './spawn';

export interface ToolRunnerOptions {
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
const CUT_MARKER = '[truncated]\n';
const FALLBACK_PATH = '/usr/bin:/bin';

export function toolRunner(program: string, args: string[], opts: ToolRunnerOptions): AgentRunner {
  if (!isAbsolute(program)) throw new Error(`Give the tool's absolute path, not ${program}`);
  const provider = opts.provider ?? basename(program);
  if (namesClaudeCode(provider))
    throw new Error(
      `"${CLAUDE_CODE}" is the name of the built-in Claude Code; give the tool another name with REVIEW_FOX_AGENT_NAME`,
    );
  const launch = (spec: AgentSpec, input: AgentInput, run: Run) => {
    let child: AgentProcess;
    try {
      child = opts.spawn(program, args, {
        cwd: input.cwd,
        env: absolutePathOnly(opts.env),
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

function absolutePathOnly(env: Record<string, string | undefined>) {
  const path = env['PATH'];
  if (path === undefined) return env;
  const kept = path.split(delimiter).filter(isAbsolute);
  return { ...env, PATH: kept.length > 0 ? kept.join(delimiter) : FALLBACK_PATH };
}

function watch(child: AgentProcess, provider: string, run: Run) {
  run.push({ type: 'status', status: 'working' });
  const stdout = tailKeeper(STDOUT_KEPT);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', stdout.add);
  watchProcess(child, run, provider, (code) => {
    if (run.finished) return;
    if (code === 0) finishWithAnswer(stdout.text(), run);
    else keepStdout(stdout.text(), run);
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

function keepStdout(stdout: string, run: Run) {
  if (stdout !== '')
    run.push({ type: 'transcript', entry: { kind: 'text', text: transcriptText(stdout) } });
}

function transcriptText(stdout: string): string {
  return stdout.length > TRANSCRIPT_KEPT ? CUT_MARKER + stdout.slice(-TRANSCRIPT_KEPT) : stdout;
}

export function commandPrompt(spec: AgentSpec, input: AgentInput): string {
  return [
    spec.systemPrompt,
    input.prompt,
    'Answer with only one JSON object that matches this JSON Schema:',
    JSON.stringify(spec.outputSchema),
  ].join('\n\n');
}

export function readAnswer(stdout: string): JsonObject | undefined {
  const whole = tryParseJsonObject(stdout.trim());
  if (whole !== undefined) return whole;
  const block = lastFencedBlock(stdout);
  return block === undefined ? undefined : tryParseJsonObject(block);
}

function lastFencedBlock(text: string): string | undefined {
  let open: string[] | undefined;
  let last: string | undefined;
  for (const line of text.split('\n')) {
    if (open === undefined) {
      if (/^```\w*$/.test(line.trimEnd())) open = [];
    } else if (line.trimEnd() === '```') {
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
): AgentRunner | null {
  const command = env['REVIEW_FOX_AGENT_COMMAND']?.trim() ?? '';
  if (command === '') return null;
  if (!isAbsolute(command) || /\s/.test(command)) {
    throw new Error(
      'REVIEW_FOX_AGENT_COMMAND must be the absolute path of one executable; put arguments in a wrapper script',
    );
  }
  const provider = env['REVIEW_FOX_AGENT_NAME']?.trim() ?? '';
  return toolRunner(command, [], { spawn, env, ...(provider !== '' && { provider }) });
}
