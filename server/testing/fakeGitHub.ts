import { errorMessage } from '../../shared/errors';
import {
  GhPostError,
  type GhReviewThread,
  type GhThreadComment,
  type GitHub,
  type MyPr,
  type PostedReply,
  type PostedReviewIds,
  PR_LIMIT,
  PrNotFound,
  type PrSearch,
  type PrSummary,
  type PullRequest,
  type Release,
  type RepoRow,
  type ReviewPayload,
} from '../github/github';

// An in-memory GitHub for tests: PRs, issues and review threads are plain fixture objects,
// posted reviews are recorded with the ids they got, and `calls` lists every operation asked for
// (name + args).
export interface FakeGitHub extends GitHub {
  prs: Map<number, PullRequest>;
  issues: Map<string, { title: string; body: string }>; // by URL
  threads: Map<number, GhReviewThread[]>; // by PR number
  requested: Set<number>; // the PRs where the viewer's review was requested
  posted: { number: number; review: ReviewPayload; ids: PostedReviewIds }[];
  viewerLogin: string; // who gh acts as (default 'me'; fakePr's author is 'octocat')
  release: Release | null; // what latestRelease answers (default: no release)
  calls: { op: keyof GitHub; args: unknown[] }[];
  // Answers postReview (default: a new review id + URL, and a new id for each thread's comment and each reply),
  // or throws to make it fail.
  postResult: (number: number, review: ReviewPayload) => PostedReviewIds;
  // Whether replyToThread's replies go into the viewer's pending review (default false: published).
  // A pending reply is not added to its thread: GitHub hides it from everyone else.
  replyPending: boolean;
  // Makes the next calls of `op` fail with this error (until the key is deleted).
  fail: Partial<Record<keyof GitHub, Error>>;
}

export const fakePr = (over: Partial<PullRequest> = {}): PullRequest => ({
  number: 7,
  title: 'Add feature',
  author: 'octocat',
  additions: 0,
  deletions: 0,
  changedFiles: 0,
  isDraft: false,
  open: true,
  baseRefName: 'main',
  headSha: '',
  body: '',
  closingIssues: [],
  ...over,
});

// A review thread on the head side, current and unresolved, with one comment per entry (oldest
// first); `over` changes any other field.
export const fakeThread = (
  nodeId: string,
  comments: GhThreadComment[],
  over: Partial<GhReviewThread> = {},
): GhReviewThread => ({
  nodeId,
  resolved: false,
  outdated: false,
  fileLevel: false,
  path: 'feature.ts',
  line: 1,
  startLine: null,
  originalLine: 1,
  originalStartLine: null,
  side: 'RIGHT',
  comments,
  ...over,
});

// A review comment by `author` (null: a deleted user), at minute `minute` of a fixed hour so
// fixtures order by time.
export const fakeComment = (
  id: string,
  author: string | null,
  body: string,
  minute = 0,
): GhThreadComment => ({
  id,
  author,
  body,
  createdAt: `2026-11-27T10:${String(minute).padStart(2, '0')}:00Z`,
  url: `https://github.com/acme/widgets/pull/7#discussion_r${id}`,
});

const toSummary = ({
  number,
  title,
  author,
  additions,
  deletions,
  changedFiles,
  isDraft,
}: PullRequest): PrSummary => ({
  number,
  title,
  author,
  additions,
  deletions,
  changedFiles,
  isDraft,
});

const hasWord = (title: string, q: string) =>
  ` ${title.toLowerCase().replaceAll(/\W+/g, ' ')} `.includes(` ${q} `);

export function fakeGitHub(opts: { slug?: string; prs?: PullRequest[] } = {}): FakeGitHub {
  const [owner, name] = (opts.slug ?? 'acme/widgets').split('/', 2);
  let nextCommentId = 2000;
  // A reply is newer than every fixture comment (minute 0-59 of 10:00), so it sorts last.
  let nextReplyMinute = 0;
  const gh: FakeGitHub = {
    prs: new Map((opts.prs ?? [fakePr()]).map((p) => [p.number, p])),
    issues: new Map(),
    threads: new Map(),
    requested: new Set(),
    posted: [],
    viewerLogin: 'me',
    release: null,
    calls: [],
    fail: {},
    replyPending: false,
    postResult: (n, review) => ({
      id: String(1000 + gh.posted.length),
      url: `https://github.com/${owner}/${name}/pull/${n}#pullrequestreview-${1000 + gh.posted.length}`,
      comments: review.threads.map(() => ({ id: String(nextCommentId++) })),
      replies: review.replies.map(() => ({ id: String(nextCommentId++) })),
    }),
    async slug(repo: RepoRow) {
      record('slug', [repo.path]);
      return `${owner}/${name}`;
    },
    // Searches open PRs as GitHub does, roughly: words in the title, or an author's login. Like
    // GitHub's text search, it doesn't find a PR by its number.
    async openPrs(repo: RepoRow, search: PrSearch) {
      record('openPrs', [repo.path, search]);
      const q = search.q?.toLowerCase();
      return page(
        [...gh.prs.values()].filter(
          (p) =>
            p.open &&
            (search.requested !== true || gh.requested.has(p.number)) &&
            (q === undefined || hasWord(p.title, q) || p.author.toLowerCase() === q),
        ),
      );
    },
    async myPrs(repo: RepoRow) {
      record('myPrs', [repo.path]);
      const mine = [...gh.prs.values()].filter(
        (p) => p.open && p.author.toLowerCase() === gh.viewerLogin.toLowerCase(),
      );
      const { prs, total } = page(mine);
      return {
        total,
        prs: prs.map((pr): MyPr => ({
          ...pr,
          threads: (gh.threads.get(pr.number) ?? [])
            .filter((t) => t.comments.length > 0)
            .map((t) => ({
              resolved: t.resolved,
              newestAuthor: t.comments.at(-1)?.author ?? null,
            })),
        })),
      };
    },
    async pr(repo: RepoRow, number: number) {
      record('pr', [repo.path, number]);
      const pr = gh.prs.get(number);
      if (!pr) throw new PrNotFound(`No PR #${number}`);
      return structuredClone(pr);
    },
    async issue(repo: RepoRow, url: string) {
      record('issue', [repo.path, url]);
      const issue = gh.issues.get(url);
      if (!issue) throw new Error(`no issue ${url}`);
      return issue;
    },
    async reviewThreads(repo: RepoRow, number: number) {
      record('reviewThreads', [repo.path, number]);
      return structuredClone(gh.threads.get(number) ?? []);
    },
    async viewer(repo: RepoRow) {
      record('viewer', [repo.path]);
      return gh.viewerLogin;
    },
    async postReview(repo: RepoRow, number: number, review: ReviewPayload) {
      record('postReview', [repo.path, number]);
      try {
        const ids = gh.postResult(number, review);
        gh.posted.push({ number, review, ids });
        return ids;
      } catch (e) {
        throw new GhPostError(errorMessage(e));
      }
    },
    async latestRelease() {
      record('latestRelease', []);
      return gh.release;
    },
    async replyToThread(repo: RepoRow, threadNodeId: string, body: string): Promise<PostedReply> {
      record('replyToThread', [repo.path, threadNodeId, body]);
      for (const [number, threads] of gh.threads) {
        const thread = threads.find((t) => t.nodeId === threadNodeId);
        if (!thread) continue;
        const id = String(nextCommentId++);
        const url = `https://github.com/${owner}/${name}/pull/${number}#discussion_r${id}`;
        const createdAt = `2026-11-27T11:${String(nextReplyMinute++).padStart(2, '0')}:00Z`;
        if (!gh.replyPending)
          thread.comments.push({ id, author: gh.viewerLogin, body, createdAt, url });
        return { id, url, pending: gh.replyPending };
      }
      throw new GhPostError(`Could not resolve to a node with the global id of '${threadNodeId}'`);
    },
    async resolveThread(repo: RepoRow, threadNodeId: string) {
      record('resolveThread', [repo.path, threadNodeId]);
      const thread = [...gh.threads.values()].flat().find((t) => t.nodeId === threadNodeId);
      if (!thread)
        throw new GhPostError(
          `Could not resolve to a node with the global id of '${threadNodeId}'`,
        );
      thread.resolved = true;
    },
  };
  function page(prs: PullRequest[]) {
    return { prs: prs.slice(0, PR_LIMIT).map(toSummary), total: prs.length };
  }
  function record(op: keyof GitHub, args: unknown[]) {
    gh.calls.push({ op, args });
    const err = gh.fail[op];
    if (err) throw err;
  }
  return gh;
}
