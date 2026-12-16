import { matchesGlob } from 'node:path';

import { errorMessage } from '../../shared/errors';
import { type Draft, listPrHistory } from '../drafts/drafts';
import { bothPaths, listChangedFiles } from '../git/diff';
import { type GitHub, knownRepo } from '../github/github';
import { getReviewThreads, type ReviewThread, syncReviewThreads } from '../github/reviewThreads';
import type { Db } from '../infra/db';
import type { Exec } from '../infra/exec';
import { type Session, sessionRange } from '../sessions/session';
import { largePrOptions, type RepoConfig } from './config';
import { type ReviewDiff, reviewDiff } from './largePr';
import { type LaterReview, laterReview } from './laterReview';
import { findPushback, type Pushback } from './pushback';
import { type DiscoveredRules, discoverRules } from './rules';

// What every reviewer is given up front (spec §6.3).
export interface ReviewContext {
  title: string;
  body: string;
  linkedIssues: { number: number; title: string; body: string }[];
  diff: ReviewDiff; // changed files + full diff, or stats only for a large PR (§6.5)
  // What reviewers review instead of `diff` on a later review of the PR (#79); null = a full review.
  later: LaterReview | null;
  // Discovered rules (§5), read from the BASE commit so a PR can't rewrite its own rules (ADR 0001).
  rules: DiscoveredRules;
  threads: ReviewThread[]; // existing GitHub review threads, so covered points aren't re-raised
  priorDrafts: Draft[]; // the PR history's accepted, discarded and posted drafts (#21)
  // The session's agent drafts the user restored from suppressed (#22): kept as not-duplicates.
  restoredDrafts: Draft[];
  pushback: PushbackCheck; // the threads the follow-up agent answers (#23)
}

// The threads with pushback, or why they couldn't be checked: only threads fetched just now count
// (a stored copy may miss the user's latest reply), and the viewer's login must be known.
export type PushbackCheck = { threads: Pushback[] } | { error: string };

// The states of a prior issue (#21); suggested and suppressed drafts were never decided.
const PRIOR_STATES = new Set<Draft['state']>(['accepted', 'discarded', 'posted']);

// `config`: the repo config, already parsed (see ReviewPlan). `wholePr`: a full review even when
// the PR was reviewed before ("Review the whole PR", #79).
export async function gatherContext(
  { db, exec, github }: { db: Db; exec: Exec; github: GitHub },
  session: Session,
  config: RepoConfig,
  wholePr = false,
): Promise<ReviewContext> {
  const range = { ...sessionRange(exec, session), cwd: session.worktreePath };
  // Both sides of a rename count as changed when scoping nested AGENTS.md/CLAUDE.md; files the
  // large-PR exclusions leave out of review (lockfiles, vendored, generated) don't.
  const { exclusions } = largePrOptions(config);
  const changedPaths = (await listChangedFiles(range))
    .flatMap(bothPaths)
    .filter((p) => exclusions.every((g) => !matchesGlob(p, g)));
  const rules = await discoverRules(exec, session.worktreePath, session.baseSha, changedPaths);
  const diff = await reviewDiff(range, largePrOptions(config));
  const later = wholePr ? null : await laterReview({ db, exec }, session, largePrOptions(config));
  const history = listPrHistory(db, session.id);
  // A follow-up is a reply in a thread, not an issue of its own: the thread is the prior issue.
  const priorDrafts = history.filter((d) => d.followUp === null && PRIOR_STATES.has(d.state));
  const restoredDrafts = history.filter(
    (d) =>
      d.sessionId === session.id &&
      d.state === 'suggested' &&
      (d.duplicateOfDraftId !== null || d.duplicateOfThreadId !== null),
  );
  // A local session (#32) has no PR: no description, linked issues or GitHub threads.
  if (session.kind === 'local') {
    return {
      title: session.title,
      body: '',
      linkedIssues: [],
      threads: [],
      priorDrafts,
      restoredDrafts,
      pushback: { threads: [] },
      diff,
      later,
      rules,
    };
  }

  const repo = knownRepo(db, session.repo);
  const pr = await github.pr(repo, session.prNumber);
  const linkedIssues = [];
  for (const ref of pr.closingIssues.slice(0, 3)) {
    try {
      const issue = await github.issue(repo, ref.url);
      linkedIssues.push({ number: ref.number, title: issue.title, body: issue.body });
    } catch {
      // A linked issue we can't read (other repo, no access) is skipped.
    }
  }

  let threads: ReviewThread[];
  let pushback: PushbackCheck;
  try {
    threads = await syncReviewThreads({ db, github }, repo, session);
    const viewer = await github.viewer(repo);
    pushback = { threads: findPushback(threads, viewer, history) };
  } catch (e) {
    threads = getReviewThreads(db, session.id); // last fetched copy, if any
    pushback = { error: errorMessage(e) };
  }

  return {
    threads,
    priorDrafts,
    restoredDrafts,
    pushback,
    title: pr.title,
    body: pr.body,
    linkedIssues,
    diff,
    later,
    rules,
  };
}
