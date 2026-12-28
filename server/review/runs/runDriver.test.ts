import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { limitConcurrency } from '../../agents/limit';
import { retryStartupRefusal } from '../../agents/retry';
import type { AgentHandle, AgentInput, AgentRunner, AgentSpec } from '../../agents/runner';
import { type Db, openDb } from '../../infra/db';
import type { Exec } from '../../infra/exec';
import type { Session } from '../../sessions/session';
import { fakeGitHub } from '../../testing/fakeGitHub';
import { makeTempHome, type TempHome } from '../../testing/fixtures';
import { noRunner } from '../../testing/testApp';
import { NO_USAGE, type RunControl, RunDriver } from './runDriver';
import { readRun } from './storedRuns';

const session: Session = {
  id: 1,
  kind: 'pr',
  repo: '',
  prNumber: 1,
  title: '',
  baseSha: 'b',
  headSha: 'h',
  worktreePath: '',
  status: 'open',
  createdAt: '',
  closedAt: null,
  steps: [],
  error: null,
  worktreeOk: true,
  rebase: null,
  baseRef: null,
  prUrl: null,
};

const exec: Exec = () => Promise.reject(new Error('no commands in this test'));

let tmp: TempHome;
let db: Db;
let runId: number;

beforeEach(() => {
  tmp = makeTempHome();
  db = openDb(tmp.home);
  db.exec(`
    INSERT INTO repos (id, path) VALUES (1, '/dev/widgets');
    INSERT INTO sessions (id, repo_id, pr_number, title, base_sha, head_sha, worktree_path, status, created_at)
      VALUES (1, 1, 1, '', 'b', 'h', '', 'open', '2026-12-01');`);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO agent_runs (session_id, agent_key, model, status, started_at) VALUES (1, 'security', 'claude-haiku-5-5', 'working', '2026-12-01')`,
    )
    .run();
  runId = Number(lastInsertRowid);
});

afterEach(() => {
  db.close();
  tmp.remove();
});

function driver(runner: AgentRunner = noRunner): RunDriver {
  const control: RunControl = {
    deps: {
      db,
      exec,
      github: fakeGitHub(),
      home: tmp.home,
      runner: noRunner,
      now: () => new Date('2026-12-01T12:00:00.000Z'),
      names: (key) => key,
    },
    update: (id, sql, ...params) => {
      db.prepare(`UPDATE agent_runs SET ${sql} WHERE id = ?`).run(...params, id);
    },
    emit: () => undefined,
  };
  return new RunDriver(control, runId, session, new AbortController().signal, runner);
}

const result = { output: {}, model: null, usage: NO_USAGE };
const stored = () => readRun(db, runId, (k) => k);
const boom = () => {
  throw new Error('boom');
};

describe('RunDriver.finishWith', () => {
  it.each([
    [null, 'Could not report the saved results: boom'],
    ['Duplicate check failed', 'Duplicate check failed Could not report the saved results: boom'],
  ])(
    'still finishes a saved run with note %s when the step after the save throws',
    (note, error) => {
      driver().finishWith(result, () => null, note, boom);

      expect(stored()).toMatchObject({ status: 'done', error });
    },
  );

  it('fails the run and skips the step after the save when the save throws', () => {
    let called = false;
    driver().finishWith(result, boom, null, () => {
      called = true;
    });

    expect(called).toBe(false);
    expect(stored()?.status).toBe('error');
  });
});

const spec: AgentSpec = {
  key: 'security',
  model: 'claude-sonnet-5-6',
  systemPrompt: '',
  outputSchema: {},
  readOutput: (output) => ({ output }),
};

const brief = () =>
  Promise.resolve({
    rules: { rules: [], missing: null, skipped: [] },
    spec,
    prompt: '',
    diff: { section: '', files: [], note: '', diff: null },
  });

const reporting = (model: string | null): AgentRunner => ({
  ...noRunner,
  modelFor: () => model,
});

class ModelRunner implements AgentRunner {
  constructor(private readonly model: string) {}

  modelFor(): string {
    return this.model;
  }

  start<T>(agent: AgentSpec<T>, input: AgentInput): AgentHandle<T> {
    return noRunner.start(agent, input);
  }

  cancel(handle: AgentHandle): void {
    noRunner.cancel(handle);
  }
}

describe('RunDriver.prepare', () => {
  it("records the spec's model when the runner does not say which model it runs", async () => {
    await driver().prepare(brief, null);

    expect(stored()?.model).toBe('claude-sonnet-5-6');
  });

  it('records the model the runner says it runs', async () => {
    await driver(reporting('gpt-x')).prepare(brief, null);

    expect(stored()?.model).toBe('gpt-x');
  });

  it('records no model when the runner says it runs none, and a result without one keeps it so', async () => {
    const run = driver(reporting(null));
    await run.prepare(brief, null);
    run.finishWith(result, () => null);

    expect(stored()?.model).toBe('');
  });

  it('lets the model a result reports win over a runner that says none', async () => {
    const run = driver(reporting(null));
    await run.prepare(brief, null);
    run.finishWith({ ...result, model: 'm2' }, () => null);

    expect(stored()?.model).toBe('m2');
  });

  it('records the model a class runner says it runs, through the concurrency cap and the retry', async () => {
    await driver(retryStartupRefusal(limitConcurrency(new ModelRunner('class-model'), 5))).prepare(
      brief,
      null,
    );

    expect(stored()?.model).toBe('class-model');
  });
});
