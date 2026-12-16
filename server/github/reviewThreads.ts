import { errorMessage } from '../../shared/errors';
import type { Db } from '../infra/db';
import type { GitHub, RepoRow, ThreadTip } from './github';

// Existing GitHub review threads on the PR (spec §8, §6.3): fetched over GraphQL, stored per
// session, shown read-only in the diff view and handed to agents as context. Ids are GitHub's
// (64-bit) comment ids as text, so they never pass through a JS number.

export interface ReviewComment {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  url: string;
}

export interface ReviewThread {
  id: string; // GitHub id of the thread's first comment
  nodeId: string | null; // the thread's node id (#23); null for rows fetched before it was stored
  resolved: boolean;
  fileLevel: boolean; // a comment on the whole file: `line` is 1, not a real line
  path: string;
  line: number; // on `side`; for outdated threads, the line it was originally left on
  startLine: number | null; // set for multi-line comments
  side: 'LEFT' | 'RIGHT'; // LEFT = base, RIGHT = head
  outdated: boolean; // GitHub no longer maps it to a line in the current diff
  comments: ReviewComment[]; // oldest first
}

// The PR's review threads as the review-threads route returns them (#80): every thread, the
// threads to answer among them, and why they may be out of date (the sync or the viewer failed,
// so `threads` are the last stored ones).
export interface ReviewThreadList {
  threads: ReviewThread[];
  toAnswer: ReviewThread[];
  error: string | null;
}

// What the reply route returns (#81): the thread list fetched again, as the review-threads route
// returns it, and a warning when the reply exists but isn't what the user expects (it went into
// their pending review, or GitHub's answer could not be read), so it mustn't be sent again.
export interface ThreadReplyResult extends ReviewThreadList {
  warning: string | null;
}

// Replaces the session's stored threads with GitHub's current ones and returns them.
export async function syncReviewThreads(
  deps: { db: Db; github: GitHub },
  repo: RepoRow,
  session: { id: number; prNumber: number },
): Promise<ReviewThread[]> {
  const { db } = deps;
  const threads = await deps.github.reviewThreads(repo, session.prNumber);
  const insert = db.prepare(
    `INSERT INTO review_comments (session_id, github_id, in_reply_to, path, line, start_line, side, outdated,
       author, body, created_at, url, thread_node_id, resolved, file_level)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    db.prepare('DELETE FROM review_comments WHERE session_id = ?').run(session.id);
    for (const t of threads) {
      const root = t.comments[0]?.id ?? null;
      for (const c of t.comments) {
        insert.run(
          session.id,
          c.id, // text into an INTEGER column: SQLite stores it as the exact integer
          c.id === root ? null : root,
          t.path,
          t.line ?? t.originalLine ?? 1, // a file-level thread has no line at all
          t.line === null ? t.originalStartLine : t.startLine,
          t.side,
          t.outdated ? 1 : 0,
          c.author ?? 'ghost',
          c.body,
          c.createdAt,
          c.url,
          t.nodeId,
          t.resolved ? 1 : 0,
          t.fileLevel ? 1 : 0,
        );
      }
    }
  })();
  return getReviewThreads(db, session.id);
}

// The threads as last fetched for the session (empty if never fetched). For agent context.
export function getReviewThreads(db: Db, sessionId: number): ReviewThread[] {
  type Row = ReviewComment &
    Omit<ReviewThread, 'comments' | 'outdated' | 'resolved' | 'fileLevel'> & {
      inReplyTo: string | null;
      outdated: number;
      resolved: number;
      fileLevel: number;
    };
  const rows = db
    .prepare<[number], Row>(
      `SELECT CAST(github_id AS TEXT) AS id, CAST(in_reply_to AS TEXT) AS inReplyTo, path, line,
         start_line AS startLine, side, outdated, author, body, created_at AS createdAt, url,
         thread_node_id AS nodeId, resolved, file_level AS fileLevel
       FROM review_comments WHERE session_id = ? ORDER BY created_at, github_id`,
    )
    .all(sessionId);
  // Every reply points at the thread's first comment.
  const threads: ReviewThread[] = [];
  const byId = new Map<string, ReviewThread>();
  for (const r of rows) {
    const comment = {
      id: r.id,
      author: r.author,
      body: r.body,
      createdAt: r.createdAt,
      url: r.url,
    };
    const root = r.inReplyTo === null ? undefined : byId.get(r.inReplyTo);
    if (root) root.comments.push(comment);
    else {
      const thread = {
        id: r.id,
        nodeId: r.nodeId,
        resolved: r.resolved === 1,
        fileLevel: r.fileLevel === 1,
        path: r.path,
        line: r.line,
        startLine: r.startLine,
        side: r.side,
        outdated: r.outdated === 1,
        comments: [comment],
      };
      threads.push(thread);
      byId.set(r.id, thread);
    }
  }
  return threads;
}

// Whether a login is the viewer's: logins ignore case.
export const isViewer =
  (viewer: string) =>
  (login: string): boolean =>
    login.toLowerCase() === viewer.toLowerCase();

// Feedback waiting (#74): an unresolved thread whose newest comment isn't the viewer's. Anyone
// else's comment counts, a bot's or a deleted user's included; outdated threads count. The
// threads to answer on the viewer's own PR and the repo page's feedback-waiting list (#76) use it.
export const feedbackWaiting = (thread: ThreadTip, viewer: string): boolean =>
  !thread.resolved && (thread.newestAuthor === null || !isViewer(viewer)(thread.newestAuthor));

// The threads to answer (#80): unresolved, with a node id to reply to, and either started by the
// viewer (whoever spoke last) or started by someone else where the viewer commented and someone
// else commented after the viewer's last comment. On the viewer's own PR the rule is feedback
// waiting instead (#74). Outdated threads count. Pushback is the part of these the follow-up
// agent answers.
function threadsToAnswer(threads: ReviewThread[], viewer: string, ownPr: boolean): ReviewThread[] {
  const mine = isViewer(viewer);
  return threads.filter((thread) => {
    const authors = thread.comments.map((c) => c.author);
    const [root] = authors;
    if (root === undefined || thread.resolved || thread.nodeId === null) return false;
    if (ownPr)
      return feedbackWaiting({ resolved: false, newestAuthor: authors.at(-1) ?? root }, viewer);
    if (mine(root)) return true;
    const last = authors.findLastIndex(mine);
    return last !== -1 && last < authors.length - 1;
  });
}

// The PR's review threads fetched again from GitHub, with the threads to answer. If the sync
// fails, the last stored threads stand in; if the viewer can't be read, none are to answer, and if
// the PR's author can't, the rule for other people's PRs picks them. The error comes with them
// (the sync's, if more than one fails).
export async function reviewThreadList(
  deps: { db: Db; github: GitHub },
  repo: RepoRow,
  session: { id: number; prNumber: number },
): Promise<ReviewThreadList> {
  let threads: ReviewThread[];
  let error: string | null = null;
  const failed = (e: unknown) => {
    error ??= errorMessage(e);
  };
  try {
    threads = await syncReviewThreads(deps, repo, session);
  } catch (e) {
    threads = getReviewThreads(deps.db, session.id);
    failed(e);
  }
  const [viewer, author] = await Promise.all([
    deps.github.viewer(repo).catch((e: unknown) => failed(e)),
    deps.github.pr(repo, session.prNumber).then(
      (pr) => pr.author,
      (e: unknown) => failed(e),
    ),
  ]);
  const ownPr = viewer !== undefined && author !== undefined && isViewer(viewer)(author);
  const toAnswer = viewer === undefined ? [] : threadsToAnswer(threads, viewer, ownPr);
  return { threads, toAnswer, error };
}
