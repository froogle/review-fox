import { homedir } from 'node:os';

import { createCliRunner } from './cliRunner';
import type { AgentRunner } from './runner';
import { spawnAgent } from './spawn';

export function claudeCodeRunner(env: Record<string, string | undefined>): AgentRunner {
  return createCliRunner({ spawn: spawnAgent, userHome: homedir(), env });
}
