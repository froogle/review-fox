import type { AgentRunner } from './runner';

export const CLAUDE_CODE = 'claude-code';

const builtIn = new WeakSet<AgentRunner>();

export function builtInClaudeCode<R extends AgentRunner>(runner: R): R {
  builtIn.add(runner);
  return runner;
}

export function isBuiltInClaudeCode(runner: AgentRunner): boolean {
  return builtIn.has(runner);
}
