import { describe, expect, it } from 'vitest';

import { commandPrompt, commandProvider, readAnswer } from './commandRunner';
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
