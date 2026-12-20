import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { errorMessage } from '../../shared/errors';
import { type Exec, failedOutput } from '../infra/exec';
import { parseJson, stringOrEmpty } from '../infra/json';
import { RELEASE_VERSION } from '../infra/version';
import {
  ghArray,
  ghBoolean,
  ghErrorText,
  ghNumber,
  ghObject,
  ghPath,
  ghString,
  type GraphQl,
} from './ghJson';
import {
  GhPostError,
  type GitHub,
  hasSlug,
  type MyPr,
  PR_LIMIT,
  PrNotFound,
  type PrSummary,
  type PullRequest,
  ReplyUnconfirmed,
  type RepoName,
  type RepoRow,
  type ThreadTip,
} from './github';
import { postPendingReview } from './postPendingReview';
import { readReviewThreads } from './threadQueries';

const LATEST_RELEASE = 'repos/froogle/review-fox/releases/latest';

const PR_FIELDS = 'number,title,author,additions,deletions,changedFiles,isDraft';
const NO_SUCH_PR = 'Could not resolve to a PullRequest';

const toSummary = (value: unknown): PrSummary => {
  const p = ghObject(value);
  return {
    isDraft: ghBoolean(p, 'isDraft'),
    number: ghNumber(p, 'number'),
    title: ghString(p, 'title'),
    author: ghString(ghObject(p['author']), 'login'),
    additions: ghNumber(p, 'additions'),
    deletions: ghNumber(p, 'deletions'),
    changedFiles: ghNumber(p, 'changedFiles'),
  };
};

const toPullRequest = (value: unknown): PullRequest => {
  const p = ghObject(value);
  const closing = p['closingIssuesReferences'] ?? [];
  return {
    ...toSummary(p),
    open: ghString(p, 'state') === 'OPEN',
    baseRefName: ghString(p, 'baseRefName'),
    headSha: ghString(p, 'headRefOid'),
    body: stringOrEmpty(p['body']),
    closingIssues: ghArray(closing).map((issueValue) => {
      const issue = ghObject(issueValue);
      return { number: ghNumber(issue, 'number'), url: ghString(issue, 'url') };
    }),
  };
};

// User text only ever becomes a quoted term in the search query: quotes, backslashes and control
// characters are dropped so it can't close the quote and add qualifiers. A lone word (a login, a
// branch) also matches the author and head branch.
function textQuery(q: string): string | null {
  const text = q
    .replaceAll(/["\\\p{Cc}]/gu, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  if (/^#?\d+$/.test(text)) return `"${text.replace('#', '')}"`;
  if (/^[A-Za-z0-9][\w./-]*$/.test(text)) return `("${text}" OR author:${text} OR head:${text})`;
  return `"${text}"`;
}

// The search query for open PRs in the repo, most recently updated first, then the qualifiers and
// the user's text. The slug comes from gh, never from the user.
function searchQuery(slug: string, terms: (string | null)[]): string {
  return [`repo:${slug} is:pr is:open sort:updated-desc`, ...terms]
    .filter((t) => t !== null)
    .join(' ');
}

const SEARCH_PR_FIELDS = `number title author { login } additions deletions changedFiles isDraft`;
// ISSUE_ADVANCED: the plain ISSUE search ignores OR between text and qualifiers, so a lone word
// would find nothing.
const SEARCH_PRS = `query SearchPrs($q: String!) {
  search(query: $q, type: ISSUE_ADVANCED, first: ${PR_LIMIT}) { issueCount nodes { ... on PullRequest { ${SEARCH_PR_FIELDS} } } }
}`;
// Each thread's last few comments: the newest published one is among them unless the viewer has
// more than that pending. Only a PR's first 100 threads are read (GitHub's page size; one call for
// every PR): feedback waiting on a PR with more misses any in the rest.
const MY_PRS = `query MyPrs($q: String!) {
  search(query: $q, type: ISSUE, first: ${PR_LIMIT}) { issueCount nodes { ... on PullRequest { ${SEARCH_PR_FIELDS}
    reviewThreads(first: 100) { nodes { isResolved comments(last: 5) { nodes { state author { login } } } } } } } }
}`;

// A thread's resolved state and the author of its newest published comment; null when nothing in
// it is published yet.
function toThreadTip(value: unknown): ThreadTip | null {
  const t = ghObject(value);
  const published = ghArray(ghObject(t['comments'])['nodes'])
    .map(ghObject)
    .filter((c) => ghString(c, 'state') !== 'PENDING');
  const newest = published.at(-1);
  if (!newest) return null;
  const author = newest['author'];
  return {
    resolved: ghBoolean(t, 'isResolved'),
    newestAuthor: author === null ? null : ghString(ghObject(author), 'login'),
  };
}

const toMyPr = (value: unknown): MyPr => ({
  ...toSummary(value),
  threads: ghArray(ghObject(ghObject(value)['reviewThreads'])['nodes'])
    .map(toThreadTip)
    .filter((t) => t !== null),
});

// A reply with no pullRequestReviewId: GitHub publishes it at once (ADR 0005), unless the viewer
// has a pending review on the PR, which it then joins.
const REPLY_TO_THREAD = `mutation ReplyToThread($input: AddPullRequestReviewThreadReplyInput!) {
  addPullRequestReviewThreadReply(input: $input) { comment { fullDatabaseId url state } }
}`;
const RESOLVE_THREAD = `mutation ResolveThread($input: ResolveReviewThreadInput!) {
  resolveReviewThread(input: $input) { thread { isResolved } }
}`;

// The `gh` CLI adapter (spec §2: all GitHub access goes through gh). Runs in the repo's checkout.
// Uses the row's owner/name when known (withSlugCache fills them in), else asks gh.
export function ghGitHub(exec: Exec, tmpDir: string): GitHub {
  const gh = async (repo: RepoRow, args: string[]): Promise<unknown> =>
    parseJson((await exec('gh', args, { cwd: repo.path })).stdout);
  // Each request goes in a file, so user text (bodies, paths) never passes through gh's flag
  // parsing (`-F` reads `@x` as a file) or the command line.
  const graphql =
    (repo: RepoRow): GraphQl =>
    async (query, variables) => {
      await mkdir(tmpDir, { recursive: true });
      const input = join(tmpDir, `graphql-${randomUUID()}.json`);
      await writeFile(input, JSON.stringify({ query, variables }));
      try {
        return ghPath(ghObject(await gh(repo, ['api', 'graphql', '--input', input])), 'data');
      } finally {
        await rm(input, { force: true });
      }
    };
  const repoName = async (repo: RepoRow): Promise<RepoName> => {
    if (hasSlug(repo)) return { owner: repo.owner, name: repo.name };
    const r = ghObject(await gh(repo, ['repo', 'view', '--json', 'owner,name']));
    return { owner: ghString(ghObject(r['owner']), 'login'), name: ghString(r, 'name') };
  };
  const slug = async (repo: RepoRow) => {
    const { owner, name } = await repoName(repo);
    return `${owner}/${name}`;
  };
  // One GraphQL search for open PRs in the repo: the `search` field of its answer.
  const searchPrs = async (repo: RepoRow, query: string, terms: (string | null)[]) => {
    const q = searchQuery(await slug(repo), terms);
    return ghPath(await graphql(repo)(query, { q }), 'search');
  };
  return {
    slug,
    async openPrs(repo, search) {
      const found = await searchPrs(repo, SEARCH_PRS, [
        search.requested === true ? 'review-requested:@me' : null, // directly or via a team
        search.q === undefined ? null : textQuery(search.q),
      ]);
      return {
        prs: ghArray(found['nodes']).map(toSummary),
        total: ghNumber(found, 'issueCount'),
      };
    },
    async myPrs(repo) {
      const found = await searchPrs(repo, MY_PRS, ['author:@me']);
      return { prs: ghArray(found['nodes']).map(toMyPr), total: ghNumber(found, 'issueCount') };
    },
    async pr(repo, number) {
      const args = [
        'pr',
        'view',
        String(number),
        '--repo',
        await slug(repo),
        '--json',
        `${PR_FIELDS},state,baseRefName,headRefOid,body,closingIssuesReferences`,
      ];
      const output = await gh(repo, args).catch((e: unknown) => {
        if (ghErrorText(e).includes(NO_SUCH_PR))
          throw new PrNotFound(`No PR #${number}`, { cause: e });
        throw e;
      });
      return toPullRequest(output);
    },
    async issue(repo, url) {
      const i = ghObject(await gh(repo, ['issue', 'view', url, '--json', 'title,body']));
      return { title: ghString(i, 'title'), body: stringOrEmpty(i['body']) };
    },
    async reviewThreads(repo, number) {
      try {
        return await readReviewThreads(graphql(repo), await repoName(repo), number);
      } catch (e) {
        if (e instanceof TypeError) throw e;
        throw new Error(ghErrorText(e), { cause: e });
      }
    },
    async viewer(repo) {
      return ghString(ghObject(await gh(repo, ['api', 'user'])), 'login');
    },
    async postReview(repo, number, review) {
      return postPendingReview(graphql(repo), await repoName(repo), number, review);
    },
    // Always github.com (a user's GH_HOST mustn't redirect it). GitHub's "latest" is the newest
    // published non-prerelease release; the URL is built from the checked tag, not taken from gh.
    async latestRelease() {
      let stdout: string;
      try {
        ({ stdout } = await exec('gh', ['api', '--hostname', 'github.com', LATEST_RELEASE], {
          timeoutMs: 30_000,
        }));
      } catch (e) {
        // gh exits 1 with "gh: Not Found (HTTP 404)" when there is no release yet.
        if (failedOutput(e).stderr.includes('(HTTP 404)')) return null;
        throw e;
      }
      const tag = ghString(ghObject(parseJson(stdout)), 'tag_name');
      const version = tag.slice(1);
      if (!tag.startsWith('v') || !RELEASE_VERSION.test(version))
        throw new TypeError(`Unexpected output from gh: ${tag} is not a release tag`);
      return { version, url: `https://github.com/froogle/review-fox/releases/tag/${tag}` };
    },
    // A failed gh run (it carries its output) is GitHub's or gh's refusal. Anything else (output
    // that can't be read, a timeout) leaves the reply unconfirmed: GitHub may have posted it.
    // `state` is PENDING or SUBMITTED; any other text counts as published, a missing one as unread.
    async replyToThread(repo, threadNodeId, body) {
      try {
        const added = await graphql(repo)(REPLY_TO_THREAD, {
          input: { pullRequestReviewThreadId: threadNodeId, body },
        });
        const comment = ghPath(added, 'addPullRequestReviewThreadReply', 'comment');
        return {
          id: ghString(comment, 'fullDatabaseId'),
          url: ghString(comment, 'url'),
          pending: ghString(comment, 'state') === 'PENDING',
        };
      } catch (e) {
        if (e instanceof Error && ('stdout' in e || 'stderr' in e))
          throw new GhPostError(ghErrorText(e), { cause: e });
        throw new ReplyUnconfirmed(errorMessage(e), { cause: e });
      }
    },
    // Resolving again is harmless, so every failure is a refusal the user can retry: gh's, or an
    // answer that doesn't show the thread resolved.
    async resolveThread(repo, threadNodeId) {
      let resolved: boolean;
      try {
        const data = await graphql(repo)(RESOLVE_THREAD, { input: { threadId: threadNodeId } });
        resolved = ghBoolean(ghPath(data, 'resolveReviewThread', 'thread'), 'isResolved');
      } catch (e) {
        throw new GhPostError(ghErrorText(e), { cause: e });
      }
      if (!resolved) throw new GhPostError('GitHub did not confirm the thread was resolved');
    },
  };
}
