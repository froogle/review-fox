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

export interface ReviewContext {
  title: string;
  body: string;
  linkedIssues: { number: number; title: string; body: string }[];
  diff: ReviewDiff;
  later: LaterReview | null;
  keptSuggestions: Draft[];
  // Discovered rules (§5), read from the BASE commit so a PR can't rewrite its own rules (ADR 0001).
  rules: DiscoveredRules;
  threads: ReviewThread[]; // existing GitHub review threads, so covered points aren't re-raised
  priorDrafts: Draft[]; // the PR history's accepted, discarded and posted drafts (#21)
  pushback: PushbackCheck; // the threads the follow-up agent answers (#23)
}

// The threads with pushback, or why they couldn't be checked: only threads fetched just now count
// (a stored copy may miss the user's latest reply), and the viewer's login must be known.
export type PushbackCheck = { threads: Pushback[] } | { error: string };

// The states of a prior issue (#21); suggested and suppressed drafts were never decided.
const PRIOR_STATES = new Set<Draft['state']>(['accepted', 'discarded', 'posted']);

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
  const chatted = new Set(
    db
      .prepare<[number], { draftId: number }>(
        'SELECT DISTINCT draft_id AS draftId FROM draft_chats WHERE session_id = ?',
      )
      .all(session.id)
      .map((r) => r.draftId),
  );
  // A follow-up is a reply in a thread, not an issue of its own: the thread is the prior issue.
  const priorDrafts = history.filter((d) => d.followUp === null && PRIOR_STATES.has(d.state));
  const keptSuggestions = history.filter(
    (d) =>
      d.sessionId === session.id &&
      d.state === 'suggested' &&
      (d.duplicateOfDraftId !== null ||
        d.duplicateOfThreadId !== null ||
        (d.findingId !== null && (d.yours || chatted.has(d.id)))),
  );
  if (session.kind === 'local') {
    return {
      title: session.title,
      body: '',
      linkedIssues: [],
      threads: [],
      priorDrafts,
      keptSuggestions,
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
    keptSuggestions,
    pushback,
    title: pr.title,
    body: pr.body,
    linkedIssues,
    diff,
    later,
    rules,
  };
}
