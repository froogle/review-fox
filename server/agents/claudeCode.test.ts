import { describe, expect, it } from 'vitest';

import { fakeClaude } from '../testing/fakeClaude';
import { CLAUDE_CODE, isBuiltInClaudeCode } from './claudeCode';
import { createCliRunner } from './cliRunner';
import { limitConcurrency } from './limit';
import { type AgentRunner, EventQueue } from './runner';

const cli = () => createCliRunner({ spawn: fakeClaude({ events: [] }), userHome: '/h' });

describe('isBuiltInClaudeCode', () => {
  it('marks the CLI runner as the built-in Claude Code, named claude-code', () => {
    const runner = cli();
    expect(runner.provider).toBe(CLAUDE_CODE);
    expect(CLAUDE_CODE).toBe('claude-code');
    expect(isBuiltInClaudeCode(runner)).toBe(true);
  });

  it('does not mark a runner that only names itself claude-code', () => {
    const impostor: AgentRunner = {
      provider: 'claude-code',
      start: () => ({ events: new EventQueue() }),
      cancel: () => {},
    };
    expect(isBuiltInClaudeCode(impostor)).toBe(false);
  });

  it('does not mark a runner that wraps the built-in one', () => {
    const wrapped = limitConcurrency(cli(), 5);
    expect(wrapped.provider).toBe('claude-code');
    expect(isBuiltInClaudeCode(wrapped)).toBe(false);
  });
});
