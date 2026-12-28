import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadFixtureSchema } from '../testing/fakeClaude';
import { collect } from '../testing/fixtures';
import { commandPrompt, commandRunnerFromEnv, readAnswer, toolRunner } from './commandRunner';
import type { AgentEvent, AgentRunner, AgentSpec } from './runner';
import { spawnAgent } from './spawn';

const schema = { type: 'object', properties: { findings: { type: 'array' } } };

const spec: AgentSpec = {
  key: 'security',
  model: 'opus',
  systemPrompt: 'SYSTEM: you review code.',
  outputSchema: schema,
  readOutput: (output) => ({ output }),
};

describe('commandPrompt', () => {
  it('gives the system prompt, then the prompt, then the schema as JSON', () => {
    const text = commandPrompt(spec, { cwd: '/tmp', prompt: 'PROMPT: review this diff.' });
    const system = text.indexOf(spec.systemPrompt);
    const prompt = text.indexOf('PROMPT: review this diff.');
    const json = text.indexOf(JSON.stringify(schema));
    expect(system).toBeGreaterThanOrEqual(0);
    expect(prompt).toBeGreaterThan(system);
    expect(json).toBeGreaterThan(prompt);
    expect(text).toContain('Answer with only one JSON object that matches this JSON Schema:');
  });

  it('passes the prompt through unchanged', () => {
    const prompt = 'Look at this:\n```ts\nconst a = { b: 1 };\n```\n{ "not": "json"\n$& $1';
    expect(commandPrompt(spec, { cwd: '/tmp', prompt })).toContain(`\n\n${prompt}\n\n`);
  });
});

describe('readAnswer', () => {
  const answer = { findings: [{ file: 'a.ts', line: 1 }] };
  const fence = '```';

  it('reads JSON with whitespace around it', () => {
    expect(readAnswer(`\n  ${JSON.stringify(answer)}\n\n`)).toEqual(answer);
  });

  it('reads the JSON block after prose', () => {
    const stdout = `Here is my review.\n${fence}json\n${JSON.stringify(answer)}\n${fence}\nDone.`;
    expect(readAnswer(stdout)).toEqual(answer);
  });

  it('reads a fenced block with \\r\\n line ends and a space after the opening fence', () => {
    const stdout = `Here is my review.\r\n${fence}json \r\n${JSON.stringify(answer)}\r\n${fence}\r\nDone.\r\n`;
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
    ['bare JSON that is not an object', '[1]'],
    ['a fenced block holding JSON that is not an object', `Answer:\n${fence}json\n"x"\n${fence}\n`],
  ])('gives undefined for %s', (_name, stdout) => {
    expect(readAnswer(stdout)).toBeUndefined();
  });
});

describe('toolRunner', () => {
  const tool = fileURLToPath(new URL('../../test/fixtures/tools/fakeTool.mjs', import.meta.url));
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

  const fakeToolRunner = (
    opts: { env?: Record<string, string>; program?: string; provider?: string } = {},
  ) =>
    toolRunner(opts.program ?? tool, [], {
      spawn: spawnAgent,
      env: { PATH: dirname(process.execPath), ...opts.env },
      ...(opts.provider !== undefined && { provider: opts.provider }),
    });

  const run = (mode: string, env: Record<string, string> = {}) =>
    collect(
      fakeToolRunner({ env: { FAKE_TOOL_MODE: mode, ...env } }).start(reviewSpec, {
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

  it('names its provider after the program, or as given, and runs no known model', () => {
    expect(fakeToolRunner().provider).toBe('fakeTool.mjs');
    expect(fakeToolRunner({ provider: 'my-tool' }).provider).toBe('my-tool');
    expect(fakeToolRunner().modelFor?.(reviewSpec)).toBeNull();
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

  it('fails when the answer does not match the schema', async () => {
    const status = lastStatus(await run('bad-schema'));
    expect(status?.status).toBe('error');
    expect(status?.error).toMatch(/^Output does not match the schema/);
  });

  it('fails naming the exit code, with no transcript entry', async () => {
    const events = await run('fail');
    const status = lastStatus(events);
    expect(status?.status).toBe('error');
    expect(status?.error).toContain('code 3');
    expect(texts(events)).toEqual([]);
  });

  it("keeps a failing tool's stdout as one text entry before failing on the exit code", async () => {
    const events = await run('fail-stdout');
    expect(texts(events)).toHaveLength(1);
    expect(texts(events)[0]).toContain('fake tool: not logged in');
    expect(lastStatus(events)).toEqual({
      type: 'status',
      status: 'error',
      error: 'fakeTool.mjs exited (code 3) without a result',
    });
  });

  it('fails to start a command that does not exist', async () => {
    const runner = fakeToolRunner({ program: join(cwd, 'no-such-tool') });
    const status = lastStatus(await collect(runner.start(reviewSpec, { cwd, prompt: 'p' }).events));
    expect(status?.status).toBe('error');
    expect(status?.error).toMatch(/^Could not start/);
  });

  it.each(['node', 'tools/fakeTool.mjs', '~/bin/tool', '$TOOL'])(
    'refuses %j as the program because it is not an absolute path',
    (program) => {
      expect(() => fakeToolRunner({ program })).toThrow(/absolute/);
    },
  );

  it('refuses a program whose file is named claude-code', () => {
    expect(() => fakeToolRunner({ program: '/opt/x/claude-code' })).toThrow(/claude-code/);
  });

  it('succeeds through a lot of output, keeping its last 65,536 characters in the transcript', async () => {
    const events = await run('noisy');
    expect(lastStatus(events)?.status).toBe('done');
    expect(texts(events)).toHaveLength(1);
    const [text = ''] = texts(events);
    expect(text.length).toBeLessThanOrEqual(64 * 1024 + '[truncated]\n'.length);
    expect(text.startsWith('[truncated]\n')).toBe(true);
    expect(text).toContain('One problem found.');
  });

  it("runs the tool in the input's folder with the given env and the prompt on stdin", async () => {
    const input = { cwd, prompt: 'Review this PR.' };
    const runner = fakeToolRunner({
      env: { FAKE_TOOL_MODE: 'json', FAKE_TOOL_STDIN_FILE: 'stdin.txt' },
    });
    await collect(runner.start(reviewSpec, input).events);
    expect(readFileSync(join(cwd, 'stdin.txt'), 'utf8')).toBe(commandPrompt(reviewSpec, input));
  });

  const plant = (name: string) => {
    const checkout = join(cwd, 'checkout');
    const marker = join(cwd, 'planted-ran');
    mkdirSync(checkout);
    writeFileSync(join(checkout, name), `#!/bin/sh\n: > '${marker}'\nexit 9\n`, { mode: 0o755 });
    return { checkout, marker };
  };

  it.each([':', '.:'])(
    'does not run a node planted in the review folder when PATH starts with %j',
    async (relative) => {
      const bin = join(cwd, 'bin');
      mkdirSync(bin);
      symlinkSync(process.execPath, join(bin, 'node'));
      const { checkout, marker } = plant('node');
      const runner = fakeToolRunner({ env: { FAKE_TOOL_MODE: 'json', PATH: `${relative}${bin}` } });
      const events = await collect(runner.start(reviewSpec, { cwd: checkout, prompt: 'p' }).events);
      expect(existsSync(marker)).toBe(false);
      expect(events.find((e) => e.type === 'result')).toMatchObject({ output: answer() });
      expect(lastStatus(events)?.status).toBe('done');
    },
  );

  it.each(['.', ''])(
    'does not run an interpreter planted in the review folder when PATH is %j',
    async (path) => {
      const interpreter = 'review-fox-planted-interpreter';
      const { checkout, marker } = plant(interpreter);
      const program = join(cwd, 'tool');
      writeFileSync(program, `#!/usr/bin/env ${interpreter}\n`, { mode: 0o755 });
      const runner = fakeToolRunner({ program, env: { PATH: path } });
      await collect(runner.start(reviewSpec, { cwd: checkout, prompt: 'p' }).events);
      expect(existsSync(marker)).toBe(false);
    },
  );

  it('ends a cancelled run and kills the tool', async () => {
    const pidFile = join(cwd, 'pid');
    const runner = fakeToolRunner({ env: { FAKE_TOOL_MODE: 'slow', FAKE_TOOL_PID_FILE: pidFile } });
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

  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'review-fox-worktree-'));
  });
  afterEach(() => {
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
    expect(commandRunnerFromEnv(env, spawnAgent)).toBeNull();
  });

  it.each([
    [' my-tool ', 'my-tool'],
    ['claude-code-wrapper', 'claude-code-wrapper'],
    ['  ', 'fakeTool.mjs'],
  ])('takes the provider name from REVIEW_FOX_AGENT_NAME %j as %j', (name, provider) => {
    const runner = commandRunnerFromEnv(
      { ...toolEnv, REVIEW_FOX_AGENT_COMMAND: tool, REVIEW_FOX_AGENT_NAME: name },
      spawnAgent,
    );
    expect(runner?.provider).toBe(provider);
  });

  it('refuses REVIEW_FOX_AGENT_NAME claude-code in any letter case', () => {
    expect(() =>
      commandRunnerFromEnv(
        { ...toolEnv, REVIEW_FOX_AGENT_COMMAND: tool, REVIEW_FOX_AGENT_NAME: ' Claude-Code ' },
        spawnAgent,
      ),
    ).toThrow(/claude-code/);
  });

  it.each([
    'codex exec',
    'node tools/review.mjs',
    'tools/fakeTool.mjs',
    '~/bin/review',
    '/usr/bin/codex exec',
  ])('refuses %j: not the absolute path of one executable', (command) => {
    expect(() =>
      commandRunnerFromEnv({ ...toolEnv, REVIEW_FOX_AGENT_COMMAND: command }, spawnAgent),
    ).toThrow(/absolute path of one executable/);
  });

  it('runs the absolute path of one executable to done', async () => {
    const runner = commandRunnerFromEnv(
      { ...toolEnv, REVIEW_FOX_AGENT_COMMAND: ` ${tool} ` },
      spawnAgent,
    );
    const events = await runReview(runner);
    expect(lastStatus(events)?.status).toBe('done');
  });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
