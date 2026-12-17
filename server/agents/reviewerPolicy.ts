import type { AgentSpec } from './runner';

// The reviewer isolation both backends apply (ADR 0001; ADR 0002 for what hc adds or drops).

export const DEFAULT_TOOLS = ['Read', 'Grep', 'Glob', 'Bash'];
const DEFAULT_ALLOWED_TOOLS = [
  'Read(./**)',
  'Bash(git log:*)',
  'Bash(git show:*)',
  'Bash(git diff:*)',
  'Bash(git blame:*)',
];

// The claude flags both backends start a reviewer with. `tools`: the built-in tools that exist at
// all. `extraRules`: allow rules on top of the read-only ones and the spec's opt-in commands.
export function isolationArgs(
  spec: AgentSpec,
  settings: object,
  tools: string[],
  extraRules: string[] = [],
): string[] {
  return [
    '--model',
    spec.model,
    '--effort',
    'medium',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--settings',
    JSON.stringify(settings),
    '--tools',
    tools.join(','),
    // Takes every value up to the next flag, so one must follow it.
    '--allowedTools',
    ...DEFAULT_ALLOWED_TOOLS,
    ...(spec.allowedCommands ?? []).map((c) => `Bash(${c}:*)`),
    ...extraRules,
    '--disallowedTools',
    'Bash(git * --output*)',
    '--permission-mode',
    'dontAsk',
  ];
}

// The --settings JSON from ADR 0001. `configDir` = CLAUDE_CONFIG_DIR,
// which holds the user's own CLAUDE.md instead of ~/.claude when set.
export function reviewerSettings(worktree: string, userHome: string, configDir?: string): object {
  return {
    disableAllHooks: true,
    claudeMdExcludes: [
      `${userHome}/.claude/**`,
      ...(configDir === undefined || configDir === '' ? [] : [`${configDir}/**`]),
    ],
    // A built-in plugin that adds an mcp__easel__chart tool to interactive sessions, which
    // --strict-mcp-config does not remove; the startup check then refuses the run (ADR 0002).
    enabledPlugins: { 'cc-plugin-easel@builtin': false },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      filesystem: { denyWrite: [worktree] },
      network: { allowedDomains: [] },
    },
  };
}
