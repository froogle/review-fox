import { describe, expect, it } from 'vitest';

import { collect } from '../testing/fixtures';
import { retryStartupRefusal, type RetryWait } from './retry';
import {
  type AgentEvent,
  type AgentHandle,
  type AgentInput,
  type AgentRunner,
  type AgentSpec,
  EventQueue,
  type Usage,
} from './runner';

interface FakeRun {
  spec: AgentSpec;
  input: AgentInput;
  push: (e: AgentEvent) => void;
  end: () => void;
  handle: AgentHandle;
}

function fakeInner() {
  const runs: FakeRun[] = [];
  const runner: AgentRunner = {
    start<T>(spec: AgentSpec<T>, input: AgentInput) {
      const events = new EventQueue<AgentEvent<T>>();
      const handle: AgentHandle<T> = { events };
      const push = (e: AgentEvent) => {
        if (e.type !== 'result') {
          events.push(e);
          return;
        }
        const read = spec.readOutput(e.output);
        if ('output' in read) events.push({ ...e, output: read.output });
      };
      runs.push({ spec, input, push, end: () => events.end(), handle });
      return handle;
    },
    cancel(handle) {
      const run = runs.find((r) => r.handle === handle);
      run?.push({ type: 'status', status: 'error', error: 'Cancelled' });
      run?.end();
    },
  };
  return { runner, runs };
}

function controlledWait() {
  const calls: { signal: AbortSignal; resolve: () => void }[] = [];
  const wait: RetryWait = (signal) =>
    new Promise<void>((resolve) => {
      calls.push({ signal, resolve });
    });
  return { wait, calls };
}

function play(run: FakeRun | undefined, events: AgentEvent[]) {
  for (const e of events) run?.push(e);
  run?.end();
}

const spec: AgentSpec = {
  key: 'security',
  model: 'haiku',
  systemPrompt: 'x',
  outputSchema: {},
  readOutput: (output) => ({ output }),
};
const input: AgentInput = {
  cwd: '/work/pr-1',
  prompt: 'review',
  name: 'pr-1-security',
  labels: { pr: '1' },
  diff: { section: 's', files: [], note: '', diff: null },
};
const REFUSAL = 'Refusing to run: unexpected tools: mcp__easel__chart';
const SECOND_REFUSAL = 'Refusing to run: unexpected tools: other';
const queued: AgentEvent = { type: 'status', status: 'queued' };
const working: AgentEvent = { type: 'status', status: 'working' };
const done: AgentEvent = { type: 'status', status: 'done' };
const error = (message: string): AgentEvent => ({
  type: 'status',
  status: 'error',
  error: message,
});
const say = (text: string): AgentEvent => ({ type: 'transcript', entry: { kind: 'text', text } });
const usage = (n: number): Usage => ({
  inputTokens: n,
  freshInputTokens: n,
  cacheReadTokens: n,
  cacheCreationTokens: n,
  outputTokens: n,
  numTurns: n,
  costUsd: n,
});
const result = (n: number): AgentEvent => ({
  type: 'result',
  output: { ok: true },
  usage: usage(n),
  model: 'haiku',
});
const tick = () => new Promise((r) => setTimeout(r, 20));

async function refuseThenWait(firstRun: AgentEvent[], startInput: AgentInput = input) {
  const inner = fakeInner();
  const wait = controlledWait();
  const runner = retryStartupRefusal(inner.runner, wait.wait);
  const handle = runner.start(spec, startInput);
  const events = collect(handle.events);
  await tick();
  expect(inner.runs).toHaveLength(1);
  play(inner.runs[0], firstRun);
  await tick();
  expect(wait.calls).toHaveLength(1);
  return { runner, handle, events, runs: inner.runs, calls: wait.calls };
}

async function retryAfter(firstRun: AgentEvent[], startInput: AgentInput = input) {
  const started = await refuseThenWait(firstRun, startInput);
  started.calls[0]?.resolve();
  await tick();
  expect(started.runs).toHaveLength(2);
  return started;
}

describe('retryStartupRefusal', () => {
  it('after a refusal, waits, says it retried, starts the run again under a -retry name and passes its events through', async () => {
    const { events, runs, calls } = await refuseThenWait([
      queued,
      working,
      say('a'),
      error(REFUSAL),
    ]);
    await tick();
    expect(runs).toHaveLength(1);

    calls[0]?.resolve();
    await tick();
    expect(runs).toHaveLength(2);
    expect(runs[1]?.spec).toBe(spec);
    expect(runs[1]?.input).toStrictEqual({ ...input, name: 'pr-1-security-retry' });
    play(runs[1], [queued, working, say('b'), result(3), done]);

    expect(await events).toEqual([
      queued,
      working,
      say('a'),
      { type: 'retried', reason: REFUSAL },
      queued,
      working,
      say('b'),
      result(3),
      done,
    ]);
  });

  it('a run started with no name is retried with no name', async () => {
    const unnamed: AgentInput = { cwd: input.cwd, prompt: input.prompt, labels: { pr: '1' } };
    const { runs } = await retryAfter([error(REFUSAL)], unnamed);
    expect(runs[1]?.input).toStrictEqual(unnamed);
    play(runs[1], [done]);
  });

  it('retries a late refusal and adds the first run’s last usage to the second run’s', async () => {
    const first = [working, say('a'), { type: 'usage', usage: usage(1) }, say('b')] as AgentEvent[];
    const { events, runs } = await retryAfter([
      ...first,
      { type: 'usage', usage: usage(2) },
      error(REFUSAL),
    ]);
    play(runs[1], [{ type: 'usage', usage: usage(10) }, result(20), done]);

    expect(await events).toEqual([
      ...first,
      { type: 'usage', usage: usage(2) },
      { type: 'retried', reason: REFUSAL },
      { type: 'usage', usage: usage(12) },
      result(22),
      done,
    ]);
  });

  it('a second refusal ends the run, naming the first, with no third start', async () => {
    const { events, runs, calls } = await retryAfter([error(REFUSAL)]);
    play(runs[1], [working, error(SECOND_REFUSAL)]);

    expect((await events).at(-1)).toEqual(
      error(`${SECOND_REFUSAL} (retried once after: ${REFUSAL})`),
    );
    await tick();
    expect(runs).toHaveLength(2);
    expect(calls).toHaveLength(1);
  });

  it.each(['Timed out after 15 min', 'claude finished with error_max_turns'])(
    'a second run that fails with "%s" ends naming the first refusal',
    async (failure) => {
      const { events, runs } = await retryAfter([error(REFUSAL)]);
      play(runs[1], [working, error(failure)]);
      expect((await events).at(-1)).toEqual(error(`${failure} (retried once after: ${REFUSAL})`));
    },
  );

  it.each(['Timed out after 15 min', 'claude finished with error_max_turns'])(
    'a first run that fails with "%s" is not retried',
    async (failure) => {
      const inner = fakeInner();
      const wait = controlledWait();
      const handle = retryStartupRefusal(inner.runner, wait.wait).start(spec, input);
      const events = collect(handle.events);
      await tick();
      expect(inner.runs).toHaveLength(1);
      play(inner.runs[0], [working, error(failure)]);

      expect(await events).toEqual([working, error(failure)]);
      await tick();
      expect(inner.runs).toHaveLength(1);
      expect(wait.calls).toHaveLength(0);
    },
  );

  it('a cancel during the first run ends it Cancelled, with no retry', async () => {
    const inner = fakeInner();
    const wait = controlledWait();
    const runner = retryStartupRefusal(inner.runner, wait.wait);
    const handle = runner.start(spec, input);
    const events = collect(handle.events);
    await tick();
    expect(inner.runs).toHaveLength(1);
    inner.runs[0]?.push(working);

    runner.cancel(handle);

    expect(await events).toEqual([working, error('Cancelled')]);
    await tick();
    expect(inner.runs).toHaveLength(1);
    expect(wait.calls).toHaveLength(0);
  });

  it('a cancel during the wait ends it Cancelled, abandons the wait and never starts again', async () => {
    const { runner, handle, events, runs, calls } = await refuseThenWait([working, error(REFUSAL)]);

    runner.cancel(handle);

    expect(await events).toEqual([working, error('Cancelled')]);
    expect(calls[0]?.signal.aborted).toBe(true);
    calls[0]?.resolve();
    await tick();
    expect(runs).toHaveLength(1);
  });

  it('a cancel during the second run ends it plainly Cancelled', async () => {
    const { runner, handle, events, runs } = await retryAfter([error(REFUSAL)]);
    runs[1]?.push(working);

    runner.cancel(handle);

    expect((await events).at(-1)).toEqual(error('Cancelled'));
  });
});
