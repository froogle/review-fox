import { bothPaths, type ChangedFile, listChangedFiles } from '../git/diff';
import type { Db } from '../infra/db';
import type { Exec } from '../infra/exec';
import { type Session, sessionRange } from '../sessions/session';
import { type LargePrOptions, type ReviewDiff, reviewDiff } from './largePr';

export interface LaterReview {
  fromSha: string;
  rewritten: boolean;
  range: { baseSha: string; headSha: string };
  diff: ReviewDiff;
}

function lastReviewedHead(db: Db, session: Session): string | undefined {
  if (session.kind !== 'pr') return undefined;
  return db
    .prepare<[number, string], { headSha: string }>(
      `SELECT r.head_sha AS headSha FROM agent_runs r
       JOIN sessions s ON s.id = r.session_id JOIN sessions cur ON cur.id = ?
       WHERE s.kind = 'pr' AND s.repo_id = cur.repo_id AND s.pr_number = cur.pr_number
         AND r.status = 'done' AND r.agent_key NOT IN ('cartographer', 'follow-up')
         AND r.head_sha IS NOT NULL AND r.head_sha <> ?
       ORDER BY r.id DESC LIMIT 1`,
    )
    .get(session.id, session.headSha)?.headSha;
}

const reviewWholePrWhenGitCannotCompare = (): null => null;

export async function laterReview(
  { db, exec }: { db: Db; exec: Exec },
  session: Session,
  opts: LargePrOptions,
): Promise<LaterReview | null> {
  const fromSha = lastReviewedHead(db, session);
  if (fromSha === undefined) return null;
  const pr = sessionRange(exec, session);
  const since = { ...pr, baseSha: fromSha };
  const git = (...args: string[]) => exec('git', args, { cwd: pr.cwd });
  let rewritten: boolean;
  let others: ChangedFile[];
  try {
    rewritten = !(await isAncestor(git, fromSha, session.headSha));
    others = await listChangedFiles(rewritten ? since : pr);
  } catch {
    return reviewWholePrWhenGitCannotCompare();
  }
  const paths = new Set(others.flatMap(bothPaths));
  const range = rewritten ? pr : since;
  const keep = (f: ChangedFile) => bothPaths(f).some((p) => paths.has(p));
  return {
    fromSha,
    rewritten,
    range: { baseSha: range.baseSha, headSha: range.headSha },
    diff: await reviewDiff(range, opts, keep),
  };
}

async function isAncestor(
  git: (...args: string[]) => Promise<unknown>,
  a: string,
  b: string,
): Promise<boolean> {
  try {
    await git('merge-base', '--is-ancestor', a, b);
    return true;
  } catch {
    return false;
  }
}
