import { basename } from 'node:path';

import type { AgentInput, AgentSpec } from './runner';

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
