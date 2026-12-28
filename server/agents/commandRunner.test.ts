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
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadFixtureSchema } from '../testing/fakeClaude';
import { collect } from '../testing/fixtures';
import {
  commandPrompt,
  commandProvider,
  commandRunnerFromEnv,
  createCommandRunner,
  readAnswer,
} from './commandRunner';
import type { AgentEvent, AgentRunner, AgentSpec } from './runner';
import { type SpawnAgent, spawnAgent } from './spawn';

const schema = { type: 'object', properties: { findings: { type: 'array' } } };

const spec: AgentSpec = {
  key: 'security',
  model: 'opus',
  systemPrompt: 'SYSTEM: you review code.',
  outputSchema: schema,
  readOutput: (output) => ({ output }),
};

describe('commandProvider', () => {
  it.each([
    ['codex exec', 'codex'],
    ['/usr/local/bin/aider --yes', 'aider'],
    ['   codex    exec   --json ', 'codex'],
  ])('names %j as %j', (command, name) => {
    expect(commandProvider(command)).toBe(name);
  });
});

describe('commandPrompt', () => {
  it('gives the system prompt, then the prompt, then the schema as JSON', () => {
    const text = commandPrompt(spec, { cwd: '/tmp', prompt: 'PROMPT: review this diff.' });
    const system = text.indexOf(spec.systemPrompt);
    const prompt = text.indexOf('PROMPT: review this diff.');
    const json = text.indexOf(JSON.stringify(schema));
    expect(system).toBeGreaterThanOrEqual(0);
    expect(prompt).toBeGreaterThan(system);
    expect(json).toBeGreaterThan(prompt);
  });

  it('passes the prompt through unchanged', () => {
    const prompt = 'Look at this:\n```ts\nconst a = { b: 1 };\n```\n{ "not": "json"\n$& $1';
    expect(commandPrompt(spec, { cwd: '/tmp', prompt })).toContain(`\n\n${prompt}\n\n`);
  });
});

describe('readAnswer', () => {
  const answer = { findings: [{ file: 'a.ts', line: 1 }] };
  const fence = '```';

  it('reads bare JSON', () => {
    expect(readAnswer(JSON.stringify(answer))).toEqual(answer);
  });

  it('reads JSON with whitespace around it', () => {
    expect(readAnswer(`\n  ${JSON.stringify(answer)}\n\n`)).toEqual(answer);
  });

  it('reads the JSON block after prose', () => {
    const stdout = `Here is my review.\n${fence}json\n${JSON.stringify(answer)}\n${fence}\nDone.`;
    expect(readAnswer(stdout)).toEqual(answer);
  });

  it('reads the last of two fenced blocks', () => {
    const stdout = `${fence}json\n{"first":true}\n${fence}\nthen\n${fence}\n${JSON.stringify(answer)}\n${fence}\n`;
    expect(readAnswer(stdout)).toEqual(answer);
  });

  it('keeps a fence inside a JSON string as part of the answer', () => {
    const body = `See:\n${fence}ts\nconst x = 1;\n${fence}\nthat is all`;
    const quoted = { findings: [{ body }] };
    const stdout = `Review:\n${fence}json\n${JSON.stringify(quoted, null, 2)}\n${fence}\n`;
    expect(readAnswer(stdout)).toEqual(quoted);
  });

  it('does not count a fence that does not start a line', () => {
    const stdout = `prose ${fence}json\n${JSON.stringify(answer)}\n${fence}\n`;
    expect(readAnswer(stdout)).toBeUndefined();
  });

  it.each([
    ['prose only', 'I found nothing worth saying.'],
    ['a fenced block of invalid JSON', `Answer:\n${fence}json\n{ "findings": [ \n${fence}\n`],
    ['empty text', ''],
  ])('gives undefined for %s', (_name, stdout) => {
    expect(readAnswer(stdout)).toBeUndefined();
  });
});

describe('createCommandRunner', () => {
  const tool = fileURLToPath(new URL('../../test/fixtures/tools/fakeTool.mjs', import.meta.url));
  const fence = '```';
  const reviewSpec: AgentSpec = {
    key: 'security',
    model: 'opus',
    systemPrompt: 'You are the Security reviewer.',
    outputSchema: loadFixtureSchema(),
    readOutput: (output) => ({ output }),
  };
  const finding = (body: string) => ({
    severity: 'major',
    file: 'feature.ts',
    line: 1,
    title: 'Unchecked input',
    body,
  });
  const answer = (body = 'The input is not checked.') => ({
    summary: 'One problem found.',
    findings: [finding(body)],
    rulesUsed: [],
  });

  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'review-fox-tool-'));
  });
  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  const toolRunner = (
    opts: { env?: Record<string, string>; command?: string; provider?: string } = {},
  ) =>
    createCommandRunner({
      command: opts.command ?? tool,
      spawn: spawnAgent,
      env: { PATH: dirname(process.execPath), ...opts.env },
      ...(opts.provider !== undefined && { provider: opts.provider }),
    });

  const run = (mode: string, env: Record<string, string> = {}) =>
    collect(
      toolRunner({ env: { FAKE_TOOL_MODE: mode, ...env } }).start(reviewSpec, {
        cwd,
        prompt: 'Review this PR.',
      }).events,
    );

  const statuses = (events: AgentEvent[]) =>
    events.filter((e): e is Extract<AgentEvent, { type: 'status' }> => e.type === 'status');
  const texts = (events: AgentEvent[]) =>
    events
      .map((e) => (e.type === 'transcript' && e.entry.kind === 'text' ? e.entry.text : null))
      .filter((text) => text !== null);
  const lastStatus = (events: AgentEvent[]) => statuses(events).at(-1);

  it("succeeds with the tool's JSON answer, no model and no usage, then is done", async () => {
    const events = await run('json');
    const result = events.find((e) => e.type === 'result');
    expect(result).toMatchObject({
      output: answer(),
      model: null,
      usage: { numTurns: 0, costUsd: null },
    });
    expect(statuses(events).map((e) => e.status)).toEqual(['working', 'done']);
  });

  it('names its provider after the command, or as given, and runs no known model', () => {
    expect(toolRunner().provider).toBe('fakeTool.mjs');
    expect(toolRunner({ provider: 'my-tool' }).provider).toBe('my-tool');
    expect(toolRunner().modelFor?.(reviewSpec)).toBeNull();
  });

  it('reads an answer in a fenced block after chatter', async () => {
    const events = await run('fenced');
    expect(events.find((e) => e.type === 'result')).toMatchObject({ output: answer() });
  });

  it('keeps a code block inside a finding body unchanged', async () => {
    const events = await run('fenced-code');
    const body = `Check it:\n${fence}ts\nconst x = 1;\n${fence}\nthen use it.`;
    expect(events.find((e) => e.type === 'result')).toMatchObject({ output: answer(body) });
  });

  it("fails when the answer is not JSON, still keeping the tool's output as one text entry", async () => {
    const events = await run('prose');
    expect(lastStatus(events)).toEqual({
      type: 'status',
      status: 'error',
      error: "The tool's answer is not JSON",
    });
    expect(texts(events)).toHaveLength(1);
    expect(texts(events)[0]).toContain('I looked at the change and it seems fine.');
  });

  it("keeps the tool's output as one text entry on success", async () => {
    const events = await run('json');
    expect(texts(events)).toHaveLength(1);
    expect(texts(events)[0]).toContain('One problem found.');
  });

  it('fails when the answer does not match the schema', async () => {
    const status = lastStatus(await run('bad-schema'));
    expect(status?.status).toBe('error');
    expect(status?.error).toMatch(/^Output does not match the schema/);
  });

  it('fails naming the exit code and what the tool said on stderr', async () => {
    const status = lastStatus(await run('fail'));
    expect(status?.status).toBe('error');
    expect(status?.error).toContain('code 3');
    expect(status?.error).toContain('fake tool failed: boom');
  });

  it('fails to start a command that does not exist', async () => {
    const runner = toolRunner({ command: join(cwd, 'no-such-tool') });
    const status = lastStatus(await collect(runner.start(reviewSpec, { cwd, prompt: 'p' }).events));
    expect(status?.status).toBe('error');
    expect(status?.error).toMatch(/^Could not start/);
  });

  it('accepts a bare program name', () => {
    expect(() => toolRunner({ command: 'codex exec' })).not.toThrow();
  });

  it('refuses a relative path to the command', () => {
    expect(() => toolRunner({ command: 'tools/fakeTool.mjs --yes' })).toThrow(/absolute/);
  });

  it('succeeds through a lot of output, keeping its last 64 KiB in the transcript', async () => {
    const events = await run('noisy');
    expect(lastStatus(events)?.status).toBe('done');
    expect(texts(events)).toHaveLength(1);
    const [text = ''] = texts(events);
    expect(text.length).toBeLessThanOrEqual(64 * 1024 + '…(cut)'.length);
    expect(text.startsWith('…(cut)')).toBe(true);
    expect(text).toContain('One problem found.');
  });

  it("runs the tool in the input's folder with the given env and the prompt on stdin", async () => {
    const input = { cwd, prompt: 'Review this PR.' };
    const runner = toolRunner({
      env: { FAKE_TOOL_MODE: 'json', FAKE_TOOL_STDIN_FILE: 'stdin.txt' },
    });
    await collect(runner.start(reviewSpec, input).events);
    expect(readFileSync(join(cwd, 'stdin.txt'), 'utf8')).toBe(commandPrompt(reviewSpec, input));
  });

  it('ends a cancelled run and kills the tool', async () => {
    const pidFile = join(cwd, 'pid');
    const runner = toolRunner({ env: { FAKE_TOOL_MODE: 'slow', FAKE_TOOL_PID_FILE: pidFile } });
    const handle = runner.start(reviewSpec, { cwd, prompt: 'p' });
    await expect.poll(() => existsSync(pidFile)).toBe(true);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    runner.cancel(handle);
    expect(lastStatus(await collect(handle.events))).toEqual({
      type: 'status',
      status: 'error',
      error: 'Cancelled',
    });
    await expect.poll(() => isAlive(pid)).toBe(false);
  });
});

describe('commandRunnerFromEnv', () => {
  const tool = fileURLToPath(new URL('../../test/fixtures/tools/fakeTool.mjs', import.meta.url));
  const reviewSpec: AgentSpec = {
    key: 'security',
    model: 'opus',
    systemPrompt: 'You are the Security reviewer.',
    outputSchema: loadFixtureSchema(),
    readOutput: (output) => ({ output }),
  };
  const toolEnv = { PATH: dirname(process.execPath), FAKE_TOOL_MODE: 'json' };

  let startDir: string;
  let cwd: string;
  beforeEach(() => {
    startDir = mkdtempSync(join(tmpdir(), 'review-fox-start-'));
    cwd = mkdtempSync(join(tmpdir(), 'review-fox-worktree-'));
  });
  afterEach(() => {
    rmSync(startDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });

  const lastStatus = (events: AgentEvent[]) =>
    events.findLast((e): e is Extract<AgentEvent, { type: 'status' }> => e.type === 'status');
  const runReview = (runner: AgentRunner | null) => {
    if (!runner) throw new Error('No runner');
    return collect(runner.start(reviewSpec, { cwd, prompt: 'p' }).events);
  };

  it.each([
    ['unset', {}],
    ['empty', { REVIEW_FOX_AGENT_COMMAND: '' }],
    ['blank', { REVIEW_FOX_AGENT_COMMAND: '  ' }],
  ])('gives no runner when the command is %s', (_name, env) => {
    expect(commandRunnerFromEnv(env, spawnAgent, startDir)).toBeNull();
  });

  it('runs the named tool, named after its file', async () => {
    const runner = commandRunnerFromEnv(
      { ...toolEnv, REVIEW_FOX_AGENT_COMMAND: tool },
      spawnAgent,
      startDir,
    );
    expect(runner?.provider).toBe('fakeTool.mjs');
    const events = await runReview(runner);
    expect(events.some((e) => e.type === 'result')).toBe(true);
  });

  it.each([
    [' my-tool ', 'my-tool'],
    ['  ', 'fakeTool.mjs'],
  ])('takes the provider name from REVIEW_FOX_AGENT_NAME %j as %j', (name, provider) => {
    const runner = commandRunnerFromEnv(
      { ...toolEnv, REVIEW_FOX_AGENT_COMMAND: tool, REVIEW_FOX_AGENT_NAME: name },
      spawnAgent,
      startDir,
    );
    expect(runner?.provider).toBe(provider);
  });

  it('starts a bare program name as given, not as a path', async () => {
    const spawned: { cmd: string; args: string[] }[] = [];
    const spawn: SpawnAgent = (cmd, args) => {
      spawned.push({ cmd, args });
      throw new Error('not started in this test');
    };
    const runner = commandRunnerFromEnv(
      { REVIEW_FOX_AGENT_COMMAND: 'codex exec' },
      spawn,
      startDir,
    );
    await runReview(runner);
    expect(spawned).toEqual([{ cmd: 'codex', args: ['exec'] }]);
  });

  it.each([
    ['a plain name', 'plain'],
    ['a space in its name', 'My Projects'],
  ])(
    "runs a relative path from the start folder (%s), not from the review's folder",
    async (_name, folder) => {
      const start = join(startDir, folder);
      mkdirSync(join(start, 'tools'), { recursive: true });
      copyFileSync(tool, join(start, 'tools', 'fakeTool.mjs'));
      chmodSync(join(start, 'tools', 'fakeTool.mjs'), 0o755);
      mkdirSync(join(cwd, 'tools'));
      writeFileSync(join(cwd, 'tools', 'fakeTool.mjs'), '#!/bin/sh\nexit 9\n', { mode: 0o755 });
      const runner = commandRunnerFromEnv(
        { ...toolEnv, REVIEW_FOX_AGENT_COMMAND: 'tools/fakeTool.mjs' },
        spawnAgent,
        start,
      );
      const events = await runReview(runner);
      expect(lastStatus(events)?.status).toBe('done');
    },
  );
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
