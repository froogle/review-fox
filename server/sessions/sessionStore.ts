import { join } from 'node:path';

import { errorMessage } from '../../shared/errors';
import { dropCallSitesIn } from '../diagram/callSites';
import { getSessionDiagram, replaceSessionGraph } from '../diagram/sessionDiagram';
import { checkout, removeWorktree } from '../git/worktrees';
import { type GitHub, knownRepo, type RepoRow } from '../github/github';
import type { Db } from '../infra/db';
import type { Exec } from '../infra/exec';
import { pathExists } from '../infra/files';
import { readStoredJson } from '../infra/json';
import { localResolver } from './localSessions';
import { prResolver } from './prSessions';
import { moveDrafts, planReanchor, RebaseConflict, rebaseResult } from './rebase';
import type { HeadResolver, RebaseState, Session, SessionStep, Step } from './session';

const newSteps = (labels: readonly string[]): SessionStep[] =>
  labels.map((label) => ({ label, status: 'pending', startedAt: null, finishedAt: null }));

const SELECT = `SELECT s.id, s.kind, s.base_ref AS baseRef, r.path AS repo, s.pr_number AS prNumber, s.title, s.base_sha AS baseSha,
  s.head_sha AS headSha, s.worktree_path AS worktreePath, s.status, s.created_at AS createdAt, s.closed_at AS closedAt,
  s.steps, s.error, s.rebase, r.owner AS repoOwner, r.name AS repoName
  FROM sessions s JOIN repos r ON r.id = s.repo_id`;

type Row = Omit<Session, 'steps' | 'worktreeOk' | 'rebase' | 'prUrl'> & {
  steps: string;
  rebase: string | null;
  repoOwner: string | null;
  repoName: string | null;
};

const toSession = async ({ repoOwner, repoName, ...row }: Row): Promise<Session> => ({
  ...row,
  steps: readStoredJson<SessionStep[]>(row.steps),
  rebase: row.rebase === null ? null : readStoredJson<RebaseState>(row.rebase),
  worktreeOk: row.status === 'open' && (await pathExists(join(row.worktreePath, '.git'))),
  prUrl:
    repoOwner !== null &&
    repoOwner !== '' &&
    repoName !== null &&
    repoName !== '' &&
    row.kind === 'pr' &&
    row.prNumber > 0
      ? `https://github.com/${repoOwner}/${repoName}/pull/${row.prNumber}`
      : null,
});

// The row is read at the call; only the worktree check is awaited.
export async function getSession(db: Db, id: number): Promise<Session | undefined> {
  const row = db.prepare<[number], Row>(`${SELECT} WHERE s.id = ?`).get(id);
  return row && toSession(row);
}

export const sessionStatus = (db: Db, id: number): Session['status'] | undefined =>
  db.prepare<[number], Pick<Session, 'status'>>('SELECT status FROM sessions WHERE id = ?').get(id)
    ?.status;

// A session this store has just written: missing only if the database lost it.
async function savedSession(db: Db, id: number): Promise<Session> {
  const session = await getSession(db, id);
  if (!session) throw new Error(`Session ${id} not found`);
  return session;
}

export function listOpenSessions(db: Db): Promise<Session[]> {
  const rows = db
    .prepare<[], Row>(`${SELECT} WHERE s.status = 'open' ORDER BY s.created_at DESC, s.id DESC`)
    .all();
  return Promise.all(rows.map(toSession));
}

// What a new session reviews: a PR, or the user's working tree against a base ref (#32).
export type SessionTarget = { kind: 'pr'; prNumber: number } | { kind: 'local'; baseRef: string };

export interface SessionAgents {
  latest(id: number): { agentKey: string; name: string; status: string }[];
  running(id: number): boolean;
  cancelSession(id: number): void;
  reviewOnOpen(session: Session): Promise<void>;
}

export interface SessionStoreDeps {
  db: Db;
  exec: Exec;
  github: GitHub;
  home: string;
  now: () => Date;
  agents: SessionAgents;
  reviewOnOpen: boolean;
}

const gitHubUnreachable = (): null => null;
const bestEffortCleanup = (): undefined => undefined;

export class HeadGone extends Error {}

export class SessionStore {
  private readonly pending = new Set<Promise<void>>();
  private readonly closing = new Map<number, Promise<void>>();
  private readonly rebuilding = new Map<number, Promise<Session | undefined>>();
  private readonly building = new Map<number, Promise<boolean>>();
  private recovering?: Promise<void>;
  private readonly at = () => this.deps.now().toISOString();

  constructor(private readonly deps: SessionStoreDeps) {}

  private track(work: Promise<void>) {
    this.pending.add(work);
    void work
      .catch((e: unknown) => console.error(`Session work failed: ${errorMessage(e)}`))
      .finally(() => this.pending.delete(work));
  }

  // The head resolver for the session's kind. `previous` (a rebase) lets a local snapshot of an
  // unchanged tree keep its commit.
  private resolver(
    repo: RepoRow,
    s: Pick<Session, 'kind' | 'prNumber' | 'baseRef'>,
    previous?: string,
  ): HeadResolver {
    const { exec, home } = this.deps;
    if (s.kind === 'pr') return prResolver(this.deps, repo, s.prNumber);
    if (s.baseRef === null) throw new Error('A local session needs a base ref');
    return localResolver(exec, repo.path, s.baseRef, join(home, 'tmp'), previous);
  }

  // Runs `steps` one at a time, calling `save` after each change. A step that throws stays
  // active until `fail()` marks it failed.
  private stepper(steps: SessionStep[], save: () => void) {
    let i = 0;
    const current = () => {
      const s = steps[i];
      if (!s) throw new Error(`Step ${i + 1} of ${steps.length} does not exist`);
      return s;
    };
    const step: Step = async (work) => {
      steps[i] = { ...current(), status: 'active', startedAt: this.at() };
      save();
      const result = await work();
      steps[i] = { ...current(), status: 'done', finishedAt: this.at() };
      save();
      i++;
      return result;
    };
    // After the last step there is no step left to mark: the error is still recorded.
    const fail = () => {
      const s = steps[i];
      if (!s) return;
      steps[i] = { ...s, status: 'failed', finishedAt: this.at() };
      save();
    };
    return { step, fail };
  }

  private async build(
    session: Session,
    steps: SessionStep[],
    resolver: HeadResolver,
  ): Promise<void> {
    const opening = this.open(session, steps, resolver);
    this.building.set(session.id, opening);
    let opened: boolean;
    try {
      opened = await opening;
    } finally {
      this.building.delete(session.id);
    }
    if (opened && this.deps.reviewOnOpen)
      await this.deps.agents.reviewOnOpen(await savedSession(this.deps.db, session.id));
  }

  private async open(
    session: Session,
    steps: SessionStep[],
    resolver: HeadResolver,
  ): Promise<boolean> {
    const { db, exec } = this.deps;
    const { id, repo, worktreePath } = session;
    const { step, fail } = this.stepper(steps, () =>
      db.prepare('UPDATE sessions SET steps = ? WHERE id = ?').run(JSON.stringify(steps), id),
    );
    let opened = false;
    try {
      const { title, baseSha, headSha } = await resolver.resolve(step);
      db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, id);
      await step(() =>
        exec('git', ['worktree', 'add', '--detach', worktreePath, headSha], { cwd: repo }),
      );
      const { changes } = db
        .prepare(
          `UPDATE sessions SET base_sha = ?, head_sha = ?, status = 'open' WHERE id = ? AND status = 'creating'`,
        )
        .run(baseSha, headSha, id);
      if (changes === 0) await removeWorktree(exec, repo, worktreePath);
      else opened = true;
    } catch (e) {
      // Clean up before reporting failure, so a retry never trips over a half-made worktree.
      if (!this.worktreeOwnedByAnother(id, worktreePath))
        await removeWorktree(exec, repo, worktreePath).catch(bestEffortCleanup);
      fail();
      db.prepare(
        `UPDATE sessions SET status = 'failed', error = ? WHERE id = ? AND status = 'creating'`,
      ).run(errorMessage(e), id);
    }
    return opened;
  }

  private worktreeOwnedByAnother(id: number, worktreePath: string): boolean {
    return (
      this.deps.db
        .prepare(
          `SELECT 1 FROM sessions WHERE worktree_path = ? AND id != ? AND status IN ('creating', 'open')`,
        )
        .get(worktreePath, id) !== undefined
    );
  }

  private async runRebase(
    session: Session,
    repo: RepoRow,
    resolver: HeadResolver,
    state: RebaseState,
    review: boolean,
  ): Promise<void> {
    const { db, exec } = this.deps;
    const { step, fail } = this.stepper(state.steps, () => this.saveRebase(session.id, state));
    let moved = false;
    let rebased = false;
    try {
      const { title, baseSha, headSha } = await resolver.resolve(step);
      const plan = await step(() => planReanchor(db, exec, repo.path, session, baseSha, headSha));
      await step(() => checkout(exec, session.worktreePath, headSha));
      moved = true;
      const result = rebaseResult(plan, headSha, review ? [] : this.deps.agents.latest(session.id));
      db.transaction(() => {
        moveDrafts(db, plan.moves, headSha);
        const map = getSessionDiagram(db, session.id);
        if (map) replaceSessionGraph(db, session.id, dropCallSitesIn(map.graph, plan.movedPaths));
        db.prepare('UPDATE sessions SET title = ?, base_sha = ?, head_sha = ? WHERE id = ?').run(
          title,
          baseSha,
          headSha,
          session.id,
        );
        this.saveRebase(session.id, { ...state, status: 'done', result });
      })();
      rebased = true;
    } catch (e) {
      if (moved)
        await checkout(exec, session.worktreePath, session.headSha).catch(() => {
          // Best effort: the rebase is reported failed either way.
        });
      Object.assign(state, { status: 'failed', error: errorMessage(e) });
      try {
        fail();
        this.saveRebase(session.id, state);
      } catch (saveError) {
        console.error(`Could not save the failed rebase: ${errorMessage(saveError)}`);
      }
    }
    if (rebased && review)
      await this.deps.agents.reviewOnOpen(await savedSession(this.deps.db, session.id));
  }

  private saveRebase(id: number, state: RebaseState) {
    this.deps.db
      .prepare('UPDATE sessions SET rebase = ? WHERE id = ?')
      .run(JSON.stringify(state), id);
  }

  // Read from the row, not the caller's snapshot: getSession awaits after reading the row, so two
  // requests can hold the same pre-rebase snapshot.
  private rebaseRunning(id: number): boolean {
    return (
      this.deps.db
        .prepare<[number], { id: number }>(
          `SELECT id FROM sessions WHERE id = ? AND json_extract(rebase, '$.status') = 'running'`,
        )
        .get(id) !== undefined
    );
  }

  private async reopen(repo: RepoRow, session: Session): Promise<Session> {
    if (session.kind !== 'pr' || session.status !== 'open' || !this.deps.reviewOnOpen)
      return session;
    const remote = await this.deps.github.pr(repo, session.prNumber).catch(gitHubUnreachable);
    if (remote === null || remote.headSha === session.headSha) return session;
    try {
      return await this.rebase(session, { review: true });
    } catch (e) {
      if (!(e instanceof RebaseConflict)) throw e;
      return savedSession(this.deps.db, session.id);
    }
  }

  private async closeNow(id: number): Promise<void> {
    const { db, exec } = this.deps;
    this.deps.agents.cancelSession(id);
    if (this.building.has(id))
      db.prepare(
        `UPDATE sessions SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'creating'`,
      ).run(this.at(), id);
    await Promise.allSettled([this.rebuilding.get(id)]);
    const session = await getSession(db, id);
    if (!session || session.status === 'closed') return;
    await removeWorktree(exec, session.repo, session.worktreePath);
    db.prepare(`UPDATE sessions SET status = 'closed', closed_at = ? WHERE id = ?`).run(
      this.at(),
      id,
    );
  }

  private async hasCommit(repo: string, sha: string): Promise<boolean> {
    try {
      await this.deps.exec('git', ['cat-file', '-e', `${sha}^0`], { cwd: repo });
      return true;
    } catch {
      return false;
    }
  }

  private async fetchHead({ kind, repo, headSha }: Session): Promise<void> {
    if (kind !== 'pr') return;
    await this.deps.exec('git', ['fetch', 'origin', headSha], { cwd: repo }).catch(() => undefined);
  }

  private async rebuildNow(id: number): Promise<Session | undefined> {
    await Promise.allSettled([this.closing.get(id)]);
    const session = await getSession(this.deps.db, id);
    if (session?.status !== 'open') return undefined;
    if (session.worktreeOk) return session;
    const { exec, db } = this.deps;
    const { repo, worktreePath, headSha } = session;
    if (!(await this.hasCommit(repo, headSha))) {
      await this.fetchHead(session);
      if (!(await this.hasCommit(repo, headSha)))
        throw new HeadGone("This review's head commit is no longer in the repo");
    }
    await removeWorktree(exec, repo, worktreePath);
    await exec('git', ['worktree', 'add', '--detach', worktreePath, headSha], { cwd: repo });
    return savedSession(db, session.id);
  }

  private async recoverNow(): Promise<void> {
    const { db, exec } = this.deps;
    const error = 'Interrupted by a server restart';
    const where = (sql: string) =>
      Promise.all(db.prepare<[], Row>(`${SELECT} WHERE ${sql}`).all().map(toSession));
    const failActive = (steps: SessionStep[]) =>
      steps.map((st) =>
        st.status === 'active' ? { ...st, status: 'failed' as const, finishedAt: this.at() } : st,
      );
    const creating = await where(`s.status = 'creating'`);
    for (const s of creating) {
      db.prepare(`UPDATE sessions SET status = 'failed', error = ?, steps = ? WHERE id = ?`).run(
        error,
        JSON.stringify(failActive(s.steps)),
        s.id,
      );
      await removeWorktree(exec, s.repo, s.worktreePath).catch(bestEffortCleanup);
    }
    const rebasing = await where(`json_extract(s.rebase, '$.status') = 'running'`);
    for (const s of rebasing) {
      const { rebase } = s;
      if (!rebase) continue;
      this.saveRebase(s.id, {
        ...rebase,
        status: 'failed',
        steps: failActive(rebase.steps),
        error,
      });
      await checkout(exec, s.worktreePath, s.headSha).catch(bestEffortCleanup);
    }
  }

  async rebuildWorktree(id: number): Promise<Session | undefined> {
    const running = this.rebuilding.get(id);
    if (running) {
      await Promise.allSettled([running]);
      return this.rebuildWorktree(id);
    }
    const rebuild = this.rebuildNow(id);
    this.rebuilding.set(id, rebuild);
    try {
      return await rebuild;
    } finally {
      this.rebuilding.delete(id);
    }
  }

  async create(repo: RepoRow, target: SessionTarget): Promise<Session> {
    const { db } = this.deps;
    const s = target.kind === 'pr' ? { ...target, baseRef: null } : { ...target, prNumber: 0 };
    const existing = db
      .prepare<[number, string, number, string | null], { id: number }>(
        `SELECT id FROM sessions WHERE repo_id = ? AND kind = ? AND pr_number = ? AND base_ref IS ? AND status IN ('creating', 'open')`,
      )
      .get(repo.id, s.kind, s.prNumber, s.baseRef);
    const closing = existing && this.closing.get(existing.id);
    if (closing) {
      await Promise.allSettled([closing]);
      return this.create(repo, target);
    }
    if (existing) return this.reopen(repo, await savedSession(db, existing.id));
    const resolver = this.resolver(repo, s);
    const steps = newSteps([...resolver.labels, 'Creating worktree']);
    const id = db.transaction(() => {
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO sessions (repo_id, kind, pr_number, base_ref, title, base_sha, head_sha, worktree_path, status, created_at, steps)
           VALUES (?, ?, ?, ?, '', '', '', '', 'creating', ?, ?)`,
        )
        .run(repo.id, s.kind, s.prNumber, s.baseRef, this.at(), JSON.stringify(steps));
      const newId = Number(lastInsertRowid);
      const name =
        s.kind === 'pr' ? `${repo.name}-${repo.id}-${s.prNumber}` : `${repo.name}-local-${newId}`;
      db.prepare('UPDATE sessions SET worktree_path = ? WHERE id = ?').run(
        join(this.deps.home, 'worktrees', name),
        newId,
      );
      return newId;
    })();
    const session = await savedSession(db, id);
    this.track(this.build(session, steps, resolver));
    return session;
  }

  async rebase(session: Session, { review = false } = {}): Promise<Session> {
    const busy = this.busy(session);
    if (busy === 'rebasing') throw new RebaseConflict('A rebase is already running');
    if (busy === 'agents') throw new RebaseConflict('Wait for the running agents to finish');
    const repo = knownRepo(this.deps.db, session.repo);
    const resolver = this.resolver(repo, session, session.headSha);
    const state: RebaseState = {
      status: 'running',
      fromHead: session.headSha,
      steps: newSteps([...resolver.labels, 'Re-anchoring drafts', 'Moving worktree']),
      error: null,
      result: null,
    };
    this.saveRebase(session.id, state);
    this.track(this.runRebase(session, repo, resolver, state, review));
    return savedSession(this.deps.db, session.id);
  }

  dismissRebase(session: Session): void {
    if (this.rebaseRunning(session.id)) throw new RebaseConflict('A rebase is running');
    this.deps.db.prepare('UPDATE sessions SET rebase = NULL WHERE id = ?').run(session.id);
  }

  // What the session is doing that blocks a rebase or a re-run of everything.
  busy(session: Session): 'rebasing' | 'agents' | null {
    if (this.rebaseRunning(session.id)) return 'rebasing';
    return this.deps.agents.running(session.id) ? 'agents' : null;
  }

  async close(id: number): Promise<Session | undefined> {
    const closing = this.closing.get(id) ?? this.closeNow(id);
    this.closing.set(id, closing);
    try {
      await closing;
    } finally {
      this.closing.delete(id);
    }
    return getSession(this.deps.db, id);
  }

  // At startup. A session still 'creating' fails (at the step that was running) and its half-made
  // worktree goes. A rebase still 'running' fails; the DB still has the old head, so the worktree
  // is put back there too.
  recover(): Promise<void> {
    this.recovering ??= this.recoverNow();
    return this.recovering;
  }

  async opened(id: number): Promise<Session | undefined> {
    await Promise.allSettled([this.building.get(id)]);
    try {
      return await getSession(this.deps.db, id);
    } catch (e) {
      console.error(`Session ${id} could not be read: ${errorMessage(e)}`);
      return undefined;
    }
  }

  // Resolves once the background creations and rebases have finished (app close, tests).
  async settled(): Promise<void> {
    await Promise.all(this.pending);
  }
}
