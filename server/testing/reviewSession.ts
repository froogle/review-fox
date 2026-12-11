import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { createCliRunner } from '../agents/cliRunner';
import type { AgentTerminals } from '../agents/openTerminal';
import type { AgentInput, AgentRunner, AgentSpec } from '../agents/runner';
import { buildApp, type RulePackProvider } from '../app';
import type { AgentRun } from '../review/storedRuns';
import { fakeClaude, type FakeScript, loadTranscript } from './fakeClaude';
import { fakeGitHub, fakePr } from './fakeGitHub';
import { createSessionAndWait, makeFixtureRepo, testAppDir } from './fixtures';

export type TestApp = ReturnType<typeof buildApp>;

export interface RecordedRun {
  spec: AgentSpec;
  input: AgentInput;
}

export interface ReviewSessionSetup {
  baseFiles?: Record<string, string>;
  prFiles?: Record<string, string>;
  scripts?: FakeScript[];
  rulePacks?: RulePackProvider;
  runner?: AgentRunner;
  terminals?: AgentTerminals;
}

const defaultSample = loadTranscript('security-sample');

// Opens a temporary fixture repo, builds an app with recorded runner calls, and creates an open PR session.
export async function openReviewSession(
  dirs: { tmp: string; home: string; root: string },
  {
    baseFiles = {},
    prFiles = {},
    scripts = [{ events: defaultSample }],
    rulePacks,
    runner: customRunner,
    terminals,
  }: ReviewSessionSetup = {},
) {
  const spawn = fakeClaude(...scripts);
  const cli = createCliRunner({ spawn, userHome: '/home/user' });
  const recorded: RecordedRun[] = [];
  const runner: AgentRunner = {
    start: (spec, input) => {
      recorded.push({ spec, input });
      return (customRunner ?? cli).start(spec, input);
    },
    cancel: (handle) => (customRunner ?? cli).cancel(handle),
  };
  const fixture = await makeFixtureRepo(dirs.tmp, join(dirs.root, 'widgets'), 7, {
    baseFiles,
    pr: (seed) => {
      const files = { 'feature.ts': 'export const x = 1;\n', ...prFiles };
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(dirname(join(seed, file)), { recursive: true });
        writeFileSync(join(seed, file), content);
      }
    },
  });
  const github = fakeGitHub({ prs: [fakePr({ title: 'Change', additions: 1, changedFiles: 1 })] });
  const app = buildApp({
    appDir: testAppDir,
    home: dirs.home,
    roots: [dirs.root],
    github,
    runner,
    ...(terminals !== undefined && { terminals }),
    ...(rulePacks !== undefined && { rulePacks }),
  });
  await app.inject({ method: 'POST', url: '/api/repos/open', payload: { path: fixture.path } });
  return { app, recorded, spawn, session: await createSessionAndWait(app, fixture.path, 7) };
}

export const sessionAgents = async (app: TestApp, id: number): Promise<AgentRun[]> =>
  (await app.inject({ method: 'GET', url: `/api/sessions/${id}/agents` })).json<AgentRun[]>();

export async function settledRuns(app: TestApp, id: number, count: number): Promise<AgentRun[]> {
  for (let i = 0; i < 300; i++) {
    const runs = await sessionAgents(app, id);
    if (runs.length === count && runs.every((r) => r.status === 'done' || r.status === 'error'))
      return runs;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`runs never settled: ${JSON.stringify(await sessionAgents(app, id))}`);
}

export const recordedFor = (recorded: RecordedRun[], key: string): RecordedRun => {
  const entry = recorded.find((r) => r.spec.key === key);
  if (!entry) throw new Error(`${key} never started`);
  return entry;
};

export const rulesPart = (prompt: string): string =>
  prompt.slice(0, prompt.indexOf('<untrusted-pr-content>'));
