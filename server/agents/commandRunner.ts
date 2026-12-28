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
