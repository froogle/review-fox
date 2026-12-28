import { describe, expect, it } from 'vitest';

import { commandPrompt, commandProvider } from './commandRunner';
import type { AgentSpec } from './runner';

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
