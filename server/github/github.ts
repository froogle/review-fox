import type { Db } from '../infra/db';

export interface RepoRow {
  id: number;
  path: string;
  owner: string | null;
  name: string | null;
}

// A repo as GitHub names it.
export interface RepoName {
  owner: string;
  name: string;
}

export interface PrSummary {
  number: number;
  title: string;
  author: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  isDraft: boolean;
}

// One PR as the review needs it: the summary plus its base branch, head commit, description
// and the issues it closes.
export interface PullRequest extends PrSummary {
  open: boolean; // not closed or merged
  baseRefName: string;
  headSha: string;
  body: string;
  closingIssues: { number: number; url: string }[];
}

export interface Issue {
  title: string;
  body: string;
}

// A review thread as GitHub's GraphQL API returns it (#23). Ids are text: the thread's node id,
// and each comment's fullDatabaseId (the REST id, 64-bit), which never passes through a JS number.
export interface GhReviewThread {
  nodeId: string; // PRRT_…: what a reply is added to
  resolved: boolean;
  outdated: boolean; // GitHub no longer maps it to the diff
  fileLevel: boolean; // a comment on the whole file: no line at all
  path: string;
  line: number | null; // null when outdated or file-level
  startLine: number | null;
  originalLine: number | null;
  originalStartLine: number | null;
  side: 'LEFT' | 'RIGHT';
  comments: GhThreadComment[]; // published ones only, oldest first
}
export interface GhThreadComment {
  id: string;
  author: string | null; // null: a deleted user
  body: string;
  createdAt: string; // when it was published
  url: string;
}

// A review to post at `commitSha`. Each inline comment is a thread on head-side lines
// startLine..line (startLine === line for one line).
export interface ReviewThreadInput {
  path: string;
  startLine: number;
  line: number;
  body: string;
}
// A reply in an existing thread (a follow-up, #24), by the thread's node id (PRRT_…).
export interface ReviewReplyInput {
  threadNodeId: string;
  body: string;
}
export interface ReviewPayload {
  commitSha: string;
  event: string;
  body: string;
  threads: ReviewThreadInput[];
  replies: ReviewReplyInput[];
}

// A posted review. Ids are GitHub's fullDatabaseId (the REST id): a 64-bit number that GraphQL
// sends as text, kept as text. `comments`: each thread's comment, and `replies`: each reply, in
// the payload's order.
export interface PostedReviewIds {
  id: string;
  url: string;
  comments: { id: string }[];
  replies: { id: string }[];
}

export class GhPostError extends Error {}
export class PrNotFound extends Error {}
// gh ran (or was cut off) but its answer can't be read: GitHub may have posted the reply.
export class ReplyUnconfirmed extends Error {}

// A reply posted in a review thread outside any review (ADR 0005): GitHub's fullDatabaseId as text,
// and whether GitHub put it into the viewer's own pending review instead of publishing it.
export interface PostedReply {
  id: string;
  url: string;
  pending: boolean;
}

// A published, non-prerelease GitHub Release of review-fox. `version` is bare ("0.2.0").
export interface Release {
  version: string;
  url: string; // its release page
}

// What the open-PR search looks for (#76): PRs where the viewer's review was requested, or free
// text (an author, title words or a PR number). The route validates it; `q` is the only free text.
export interface PrSearch {
  requested?: boolean | undefined;
  q?: string | undefined;
}

// A capped list of PRs: at most PR_LIMIT of them, and how many there are in all.
export interface PrPage<T extends PrSummary = PrSummary> {
  prs: T[];
  total: number;
}
export const PR_LIMIT = 100;

// A review thread reduced to what feedback waiting needs (#76): whether it is resolved, and who
// wrote its newest published comment (null: a deleted user).
export interface ThreadTip {
  resolved: boolean;
  newestAuthor: string | null;
}

// One of the viewer's open PRs with its review threads (those with a published comment).
export interface MyPr extends PrSummary {
  threads: ThreadTip[];
}

// The repo page's lists (#76): the viewer's open PRs with feedback waiting, all of them, and the
// PRs where their review was requested.
export interface RepoPrs {
  feedbackWaiting: PrSummary[];
  mine: PrPage;
  requested: PrPage;
}

// Everything review-fox asks of GitHub, for one repo row at a time. The repo's owner/name
// ("slug") is resolved once and cached on the row. `ghGitHub` (ghGitHub.ts) is the adapter
// over the `gh` CLI; tests use the in-memory FakeGitHub (testing/fakeGitHub.ts).
export interface GitHub {
  slug(repo: RepoRow): Promise<string>;
  // Open PRs matching the search, most recently updated first, capped at PR_LIMIT.
  openPrs(repo: RepoRow, search: PrSearch): Promise<PrPage>;
  // The viewer's open PRs with their review threads, in one call, most recently updated first,
  // capped at PR_LIMIT.
  myPrs(repo: RepoRow): Promise<PrPage<MyPr>>;
  pr(repo: RepoRow, number: number): Promise<PullRequest>;
  issue(repo: RepoRow, url: string): Promise<Issue>;
  // Every review thread on the PR, with all of its comments.
  reviewThreads(repo: RepoRow, number: number): Promise<GhReviewThread[]>;
  // The login of the user gh acts as (whose reviews these are). A PR's author is PullRequest.author.
  // withSlugCache asks for it once for the life of the server.
  viewer(repo: RepoRow): Promise<string>;
  // Posts one pending review, adds its threads and replies, then submits it (ADR 0003). Throws GhPostError
  // with GitHub's error message (else gh's) when any step fails; a review it created is deleted.
  postReview(repo: RepoRow, number: number, review: ReviewPayload): Promise<PostedReviewIds>;
  // review-fox's own latest release (not a repo row's), or null when there is none.
  latestRelease(): Promise<Release | null>;
  replyToThread(repo: RepoRow, threadNodeId: string, body: string): Promise<PostedReply>;
  // Resolves the thread outside any review (ADR 0005). Throws GhPostError with GitHub's error
  // message (else gh's), or when GitHub's answer doesn't show the thread resolved.
  resolveThread(repo: RepoRow, threadNodeId: string): Promise<void>;
}

export function findRepo(db: Db, path: string): RepoRow | undefined {
  return db
    .prepare<[string], RepoRow>('SELECT id, path, owner, name FROM repos WHERE path = ?')
    .get(path);
}

// The repo at `path`, which must be there: a session's repo row exists for as long as the session.
export function knownRepo(db: Db, path: string): RepoRow {
  const repo = findRepo(db, path);
  if (!repo) throw new Error(`${path} is not a known repo`);
  return repo;
}

export const hasSlug = (repo: RepoRow): repo is RepoRow & RepoName =>
  repo.owner !== null && repo.owner !== '' && repo.name !== null && repo.name !== '';

// Resolves each repo's owner/name once and caches it on the row and in the db (sessions show
// their PR's URL from it), whichever adapter is behind. The viewer's login is asked for once and
// kept for the life of the server (asked again only after a failure).
export function withSlugCache(db: Db, inner: GitHub): GitHub {
  const slug = async (repo: RepoRow) => {
    if (!hasSlug(repo)) {
      const [owner = null, name = null] = (await inner.slug(repo)).split('/', 2);
      db.prepare('UPDATE repos SET owner = ?, name = ? WHERE id = ?').run(owner, name, repo.id);
      repo.owner = owner;
      repo.name = name;
    }
    return `${repo.owner}/${repo.name}`;
  };
  const resolved =
    <A extends unknown[], R>(op: (repo: RepoRow, ...args: A) => Promise<R>) =>
    async (repo: RepoRow, ...args: A) => {
      await slug(repo);
      return op(repo, ...args);
    };
  let viewer: Promise<string> | null = null;
  return {
    slug,
    openPrs: resolved(inner.openPrs.bind(inner)),
    myPrs: resolved(inner.myPrs.bind(inner)),
    pr: resolved(inner.pr.bind(inner)),
    issue: resolved(inner.issue.bind(inner)),
    reviewThreads: resolved(inner.reviewThreads.bind(inner)),
    viewer(repo) {
      viewer ??= inner.viewer(repo).catch((e: unknown) => {
        viewer = null;
        throw e;
      });
      return viewer;
    },
    postReview: resolved(inner.postReview.bind(inner)),
    latestRelease: inner.latestRelease.bind(inner),
    replyToThread: inner.replyToThread.bind(inner),
    resolveThread: inner.resolveThread.bind(inner),
  };
}
