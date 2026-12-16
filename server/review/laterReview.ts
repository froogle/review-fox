import { bothPaths, type ChangedFile, listChangedFiles } from '../git/diff';
import type { Db } from '../infra/db';
import type { Exec } from '../infra/exec';
import { type Session, sessionRange } from '../sessions/session';
import { type LargePrOptions, type ReviewDiff, reviewDiff } from './largePr';

// A later review of a PR (#79): reviewers get only what is new since the last reviewed head.
export interface LaterReview {
  fromSha: string; // the last reviewed head
  // false: `fromSha` is an ancestor of the head, and `diff` is the diff from one to the other.
  // true (a force-push, or a rebase onto a newer base): `diff` is the PR's own diff, of only the
  // files whose changes differ between the two heads.
  rewritten: boolean;
  range: { baseSha: string; headSha: string }; // what `diff` is between
  diff: ReviewDiff;
}

// The head on the newest finished reviewer run of the session's PR, in any of its sessions (open
// or closed), at a head other than the session's own: a re-run at the same head repeats the
// review it re-runs. Undefined when there is none, and for a local session (no PR).
// The keys are CARTOGRAPHER's and FOLLOW_UP's, written out: importing FOLLOW_UP here would close an
// import cycle (followUp -> prompt -> context -> laterReview).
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

// What a later review of the session is given, or null for a full review: none was done before,
// or the last reviewed head can't be compared (no longer in the repo).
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
    // Rewritten: the rebase's comparison of the two heads (planReanchor) says which PR files to
    // review. Otherwise only the PR's own files are: anything the base gained in between (merged
    // in) isn't the PR's to review.
    others = await listChangedFiles(rewritten ? since : pr);
  } catch {
    return null;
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

// Whether `a` is an ancestor of `b`. An unknown commit isn't (and fails the diff after this).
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
