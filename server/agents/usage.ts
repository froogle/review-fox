import type { Usage } from './runner';

export const addUsage = (prior: Usage, u: Usage): Usage => ({
  inputTokens: prior.inputTokens + u.inputTokens,
  freshInputTokens: prior.freshInputTokens + u.freshInputTokens,
  cacheReadTokens: prior.cacheReadTokens + u.cacheReadTokens,
  cacheCreationTokens: prior.cacheCreationTokens + u.cacheCreationTokens,
  outputTokens: prior.outputTokens + u.outputTokens,
  numTurns: prior.numTurns + u.numTurns,
  costUsd: u.costUsd === null ? prior.costUsd : (prior.costUsd ?? 0) + u.costUsd,
});
