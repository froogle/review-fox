import type { JsonObject } from '../infra/json';
import {
  ghArray,
  ghBoolean,
  ghNullableNumber,
  ghObject,
  ghPath,
  ghString,
  type GraphQl,
} from './ghJson';
import type { GhReviewThread, GhThreadComment, RepoName } from './github';

const COMMENT_FIELDS =
  'pageInfo { hasNextPage endCursor } nodes { fullDatabaseId author { login } body createdAt publishedAt state url }';
const REVIEW_THREADS = `query ReviewThreads($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviewThreads(first: 50, after: $after) { pageInfo { hasNextPage endCursor }
      nodes { id isResolved isOutdated subjectType path line startLine originalLine originalStartLine diffSide
        comments(first: 100) { ${COMMENT_FIELDS} } } } } }
}`;
const THREAD_COMMENTS = `query ThreadComments($id: ID!, $after: String) {
  node(id: $id) { ... on PullRequestReviewThread { comments(first: 100, after: $after) { ${COMMENT_FIELDS} } } }
}`;

// A connection's nodes, and the cursor of its next page (null on the last: GitHub sends no cursor
// on an empty page).
function ghPage(connection: JsonObject): { nodes: unknown[]; next: string | null } {
  const info = ghObject(connection['pageInfo']);
  return {
    nodes: ghArray(connection['nodes']),
    next: info['hasNextPage'] === true ? ghString(info, 'endCursor') : null,
  };
}

// One comment, or null while it is pending: in the viewer's own unsubmitted review, so not on
// the PR for anyone else. A comment added to a pending review and submitted later counts from when
// it was published (createdAt is when it was added).
const toThreadComment = (value: unknown): GhThreadComment | null => {
  const c = ghObject(value);
  if (ghString(c, 'state') === 'PENDING') return null;
  const author = c['author'];
  const published = c['publishedAt'];
  return {
    id: ghString(c, 'fullDatabaseId'),
    author: author === null ? null : ghString(ghObject(author), 'login'),
    body: ghString(c, 'body'),
    createdAt: typeof published === 'string' ? published : ghString(c, 'createdAt'),
    url: ghString(c, 'url'),
  };
};

// Ids are 64-bit integers as text: compare them as numbers without a JS number.
const byId = (a: string, b: string): number =>
  a.length === b.length ? a.localeCompare(b) : a.length - b.length;
// Oldest first: by publish time (ISO 8601, so text order), then by id.
const byTime = (a: GhThreadComment, b: GhThreadComment): number =>
  a.createdAt === b.createdAt ? byId(a.id, b.id) : a.createdAt.localeCompare(b.createdAt);

function publishedComments(nodes: unknown[]): GhThreadComment[] {
  return nodes.map(toThreadComment).filter((c) => c !== null);
}

// One thread; its comments past the first page are read with `more`.
async function toReviewThread(
  value: unknown,
  more: (nodeId: string, after: string) => Promise<JsonObject>,
): Promise<GhReviewThread> {
  const t = ghObject(value);
  const side = t['diffSide'];
  if (side !== 'LEFT' && side !== 'RIGHT')
    throw new TypeError('Unexpected output from gh: diffSide is not LEFT or RIGHT');
  const nodeId = ghString(t, 'id');
  let page = ghPage(ghObject(t['comments']));
  const comments = publishedComments(page.nodes);
  while (page.next !== null) {
    page = ghPage(await more(nodeId, page.next));
    comments.push(...publishedComments(page.nodes));
  }
  return {
    nodeId,
    resolved: ghBoolean(t, 'isResolved'),
    outdated: ghBoolean(t, 'isOutdated'),
    fileLevel: ghString(t, 'subjectType') === 'FILE',
    path: ghString(t, 'path'),
    line: ghNullableNumber(t, 'line'),
    startLine: ghNullableNumber(t, 'startLine'),
    originalLine: ghNullableNumber(t, 'originalLine'),
    originalStartLine: ghNullableNumber(t, 'originalStartLine'),
    side,
    comments: comments.toSorted(byTime),
  };
}

// Every review thread of a PR, page by page (gh's --paginate follows only one cursor), and every
// page of each thread's comments: pushback depends on a thread's newest comment.
export async function readReviewThreads(
  graphql: GraphQl,
  { owner, name }: RepoName,
  number: number,
): Promise<GhReviewThread[]> {
  const more = async (id: string, after: string) =>
    ghObject(ghPath(await graphql(THREAD_COMMENTS, { id, after }), 'node')['comments']);
  const threads: GhReviewThread[] = [];
  let after: string | null = null;
  do {
    const data = await graphql(REVIEW_THREADS, { owner, name, number, after });
    const page = ghPage(ghPath(data, 'repository', 'pullRequest', 'reviewThreads'));
    for (const node of page.nodes) {
      const thread = await toReviewThread(node, more);
      if (thread.comments.length > 0) threads.push(thread); // all pending: not on the PR yet
    }
    after = page.next;
  } while (after !== null);
  return threads;
}
