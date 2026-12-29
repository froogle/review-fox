import { describe, expect, it } from 'vitest';

import { fakeClaude, loadFixtureSchema, loadTranscript } from '../testing/fakeClaude';
import { collect } from '../testing/fixtures';
import { createCliRunner } from './cliRunner';
import { limitConcurrency } from './limit';
import { type AgentRunner, type AgentSpec, EventQueue } from './runner';

const sample = loadTranscript('security-sample');
const spec: AgentSpec = {
  key: 'security',
  model: 'haiku',
  systemPrompt: 'x',
  outputSchema: loadFixtureSchema(),
  readOutput: (output) => ({ output }),
};
const input = { cwd: '/work/pr-1', prompt: 'review' };
const tick = () => new Promise((r) => setTimeout(r, 20));

describe('limitConcurrency', () => {
  it('runs at most N agents at once and starts the next when one finishes', async () => {
    const spawn = fakeClaude({ events: sample.slice(0, 1), hang: true });
    const runner = limitConcurrency(createCliRunner({ spawn, userHome: '/home/user' }), 2);

    const first = runner.start(spec, input);
    const second = runner.start(spec, input);
    const third = runner.start(spec, input);
    const thirdEvents = collect(third.events);
    await tick();
    expect(spawn.calls).toHaveLength(2);

    runner.cancel(first);
    await tick();
    expect(spawn.calls).toHaveLength(3);

    runner.cancel(third);
    expect((await thirdEvents).at(-1)).toEqual({
      type: 'status',
      status: 'error',
      error: 'Cancelled',
    });
    runner.cancel(second);
  });

  it('cancelling a queued agent ends it without ever starting it', async () => {
    const spawn = fakeClaude({ events: sample.slice(0, 1), hang: true });
    const runner = limitConcurrency(createCliRunner({ spawn, userHome: '/home/user' }), 1);
    const running = runner.start(spec, input);
    const queued = runner.start(spec, input);

    runner.cancel(queued);
    // A queued agent says so (the UI shows it is waiting for a slot), then ends without running.
    expect(await collect(queued.events)).toEqual([
      { type: 'status', status: 'queued' },
      { type: 'status', status: 'error', error: 'Cancelled' },
    ]);

    runner.cancel(running);
    await tick();
    expect(spawn.calls).toHaveLength(1);
  });

  it('passes events through unchanged', async () => {
    const spawn = fakeClaude({ events: sample });
    const runner = limitConcurrency(createCliRunner({ spawn, userHome: '/home/user' }), 1);
    const events = await collect(runner.start(spec, input).events);
    expect(events.at(-1)).toEqual({ type: 'status', status: 'done' });
    expect(events.some((e) => e.type === 'result')).toBe(true);
  });

  it('fails an agent whose backend throws while starting, and frees its slot', async () => {
    const cli = createCliRunner({ spawn: fakeClaude({ events: sample }), userHome: '/home/user' });
    let starts = 0;
    const inner: AgentRunner = {
      start(s, i) {
        if (starts++ === 0) throw new Error('no terminal');
        return cli.start(s, i);
      },
      cancel: (handle) => cli.cancel(handle),
    };
    const runner = limitConcurrency(inner, 1);
    const failed = runner.start(spec, input);
    const next = runner.start(spec, input);
    expect(await collect(failed.events)).toEqual([
      { type: 'status', status: 'error', error: 'no terminal' },
    ]);
    expect((await collect(next.events)).at(-1)).toEqual({ type: 'status', status: 'done' });
  });

  it("names the inner runner's provider, and none when the inner runner names none", () => {
    const unnamed: AgentRunner = {
      start: () => ({ events: new EventQueue() }),
      cancel: () => {},
    };
    const named: AgentRunner = { ...unnamed, provider: 'some-provider' };
    expect(limitConcurrency(named, 1).provider).toBe('some-provider');
    expect(limitConcurrency(unnamed, 1).provider).toBeUndefined();
  });

  it('says the model the inner runner says it runs, and has no modelFor when the inner runner has none', () => {
    const unnamed: AgentRunner = {
      start: () => ({ events: new EventQueue() }),
      cancel: () => {},
    };
    expect(limitConcurrency({ ...unnamed, modelFor: () => 'gpt-x' }, 1).modelFor?.(spec)).toBe(
      'gpt-x',
    );
    expect(limitConcurrency({ ...unnamed, modelFor: () => null }, 1).modelFor?.(spec)).toBeNull();
    expect('modelFor' in limitConcurrency(unnamed, 1)).toBe(false);
  });
});
