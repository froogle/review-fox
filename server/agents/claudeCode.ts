import type { AgentRunner } from './runner';

export const CLAUDE_CODE = 'claude-code';

export function namesClaudeCode(name: string | undefined): boolean {
  return name?.trim().toLowerCase() === CLAUDE_CODE;
}

const builtIn = new WeakSet<AgentRunner>();

export function builtInClaudeCode<R extends AgentRunner>(runner: R): R {
  builtIn.add(runner);
  return runner;
}

export function isBuiltInClaudeCode(runner: AgentRunner): boolean {
  return builtIn.has(runner);
}
