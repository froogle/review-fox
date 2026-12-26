import { describe, expect, it } from 'vitest';

import { isStartupRefusal, refusal } from './startupCheck';

describe('refusal', () => {
  it('says the run is refused and why', () => {
    expect(refusal('unexpected tools: mcp__easel__chart')).toBe(
      'Refusing to run: unexpected tools: mcp__easel__chart',
    );
  });
});

describe('isStartupRefusal', () => {
  it.each([
    'unexpected tools mcp__easel__chart',
    'unexpected tools: mcp__easel__chart',
    'MCP servers are configured',
    'permission mode is default',
  ])('is true for the refusal of %s', (problem) => {
    expect(isStartupRefusal(refusal(problem))).toBe(true);
  });

  it.each([
    'Cancelled',
    'Timed out after 15 min',
    'claude finished with an error: Refusing to run',
    '',
    `${refusal('unexpected tools: x')} (retried once after: ${refusal('unexpected tools: x')})`,
  ])('is false for %j', (error) => {
    expect(isStartupRefusal(error)).toBe(false);
  });
});
