import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { errorMessage } from '../../shared/errors';
import { RELEASE_VERSION } from '../../shared/version';
import { type Exec, failedOutput } from '../infra/exec';
import { parseJson, stringOrEmpty } from '../infra/json';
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
  type PrFilters,
  type PrSummary,
  type PullRequest,
  ReplyUnconfirmed,
  type RepoName,
  type RepoRow,
} from './github';
import { postPendingReview } from './postPendingReview';
import { readReviewThreads } from './threadQueries';

const LATEST_RELEASE = 'repos/froogle/review-fox/releases/latest';

const PR_FIELDS = 'number,title,author,additions,deletions,changedFiles,isDraft';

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
    baseRefName: ghString(p, 'baseRefName'),
    headSha: ghString(p, 'headRefOid'),
    body: stringOrEmpty(p['body']),
    closingIssues: ghArray(closing).map((issueValue) => {
      const issue = ghObject(issueValue);
      return { number: ghNumber(issue, 'number'), url: ghString(issue, 'url') };
    }),
  };
};

// User text only ever becomes a quoted term inside the single `--search=<query>` argument:
// quotes, backslashes and control characters are dropped so it can't close the quote and add
// qualifiers. A lone word (a login, a branch) also matches the author and head branch.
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

function filterArgs(f: PrFilters): string[] {
  const args: string[] = [];
  if (f.mine) args.push('--author', '@me');
  if (f.assigned) args.push('--assignee', '@me');
  if (f.draft === 'draft') args.push('--draft');
  const search = searchTerms(f);
  // One `--flag=value` argument, so gh can never read the value as a flag of its own.
  if (search.length > 0) args.push(`--search=${search.join(' ')}`);
  return args;
}

// The filters gh has no flag for, as search qualifiers, then the user's text.
function searchTerms(f: PrFilters): string[] {
  const search: string[] = [];
  if (f.draft === 'ready') search.push('draft:false');
  if (f.requested) search.push('review-requested:@me'); // directly or via a team
  if (f.reviewed === 'yes') search.push('reviewed-by:@me');
  else if (f.reviewed === 'no') search.push('-reviewed-by:@me');
  const text = f.q === undefined ? null : textQuery(f.q);
  if (text !== null) search.push(text);
  return search;
}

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
  return {
    slug,
    async openPrs(repo, filters = {}) {
      const prs = await gh(repo, [
        'pr',
        'list',
        '--repo',
        await slug(repo),
        '--state',
        'open',
        ...filterArgs(filters),
        '--json',
        PR_FIELDS,
      ]);
      return ghArray(prs).map(toSummary);
    },
    async pr(repo, number) {
      const output = await gh(repo, [
        'pr',
        'view',
        String(number),
        '--repo',
        await slug(repo),
        '--json',
        `${PR_FIELDS},baseRefName,headRefOid,body,closingIssuesReferences`,
      ]);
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
