import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type Db, openDb } from '../../infra/db';
import type { Exec } from '../../infra/exec';
import type { Session } from '../../sessions/session';
import { fakeGitHub } from '../../testing/fakeGitHub';
import { makeTempHome, type TempHome } from '../../testing/fixtures';
import { noRunner } from '../../testing/testApp';
import { NO_USAGE, type RunControl, RunDriver } from './runDriver';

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
let log: string[];
let updates: { sql: string; params: unknown[] }[];

beforeEach(() => {
  tmp = makeTempHome();
  db = openDb(tmp.home);
  log = [];
  updates = [];
});

afterEach(() => {
  db.close();
  tmp.remove();
});

function driver(): RunDriver {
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
    update: (_id, sql, ...params) => {
      log.push('update');
      updates.push({ sql, params });
    },
    emit: () => undefined,
  };
  return new RunDriver(control, 1, session, new AbortController().signal);
}

const result = { output: {}, model: null, usage: NO_USAGE };
const last = () => updates.at(-1);
const boom = () => {
  throw new Error('boom');
};

describe('RunDriver.finishWith', () => {
  it('still finishes a saved run when the step after the save throws', () => {
    driver().finishWith(result, () => null, null, boom);

    expect(updates.some((u) => u.sql.includes(`status = 'error'`))).toBe(false);
    expect(last()?.sql).toContain(`status = 'done'`);
    expect(last()?.params[0]).toContain('Could not report the saved results: boom');
  });

  it('keeps the note first when the step after the save throws', () => {
    driver().finishWith(result, () => null, 'Duplicate check failed', boom);

    expect(last()?.sql).toContain(`status = 'done'`);
    expect(last()?.params[0]).toBe(
      'Duplicate check failed Could not report the saved results: boom',
    );
  });

  it.each([null, 'Duplicate check failed'])(
    'runs the step after the save once, before finishing with note %s',
    (note) => {
      let calls = 0;
      driver().finishWith(
        result,
        () => null,
        note,
        () => {
          calls++;
          log.push('afterSave');
        },
      );

      expect(calls).toBe(1);
      expect(log).toEqual(['afterSave', 'update']);
      expect(last()?.sql).toContain(`status = 'done'`);
      expect(last()?.params[0]).toBe(note);
    },
  );

  it('fails the run and skips the step after the save when the save throws', () => {
    let called = false;
    driver().finishWith(result, boom, null, () => {
      called = true;
    });

    expect(called).toBe(false);
    expect(last()?.sql).toContain(`status = 'error'`);
    expect(last()?.params[0]).toBe('Could not save the result: boom');
  });
});
