import type {
  AgentRun,
  ChangedFile,
  Draft,
  PrSummary,
  RepoPrs,
  ReviewComment,
  ReviewThread,
  Session,
} from '../api';
import type { DraftsApi } from '../sessionState/draftQueue';
import type { Rebase } from '../sessionState/rebase';
import type { ReviewFocus } from '../sessionState/reviewFocus';
import { type CommentFeed, commentFeed, type FeedRun } from '../views/commentFeed';

// Full API objects for the web tests: plain defaults, with what the test is about in `over`.

// An open PR session.
export const aSession = (over: Partial<Session> = {}): Session => ({
  id: 1,
  kind: 'pr',
  repo: '/dev/other',
  prNumber: 7,
  title: 'Add feature',
  baseSha: 'b'.repeat(40),
  headSha: 'h'.repeat(40),
  worktreePath: '/home/.review-fox/worktrees/other-7',
  status: 'open',
  createdAt: '2026-11-28T12:00:00.000Z',
  closedAt: null,
  steps: [],
  error: null,
  worktreeOk: true,
  rebase: null,
  baseRef: null,
  prUrl: null,
  ...over,
});

export const aPr = (over: Partial<PrSummary> = {}): PrSummary => ({
  number: 7,
  title: 'Add feature',
  author: 'octocat',
  additions: 1,
  deletions: 2,
  changedFiles: 3,
  isDraft: false,
  ...over,
});

export const aRepoPrs = (
  over: { feedbackWaiting?: PrSummary[]; mine?: PrSummary[]; requested?: PrSummary[] } = {},
): RepoPrs => ({
  feedbackWaiting: over.feedbackWaiting ?? [],
  mine: { prs: over.mine ?? [], total: over.mine?.length ?? 0 },
  requested: { prs: over.requested ?? [], total: over.requested?.length ?? 0 },
});

export const aDraft = (over: Partial<Draft> = {}): Draft => ({
  id: 1,
  sessionId: 1,
  origin: 'agent',
  agentRunId: 5,
  findingId: null,
  severity: 'major',
  agentKey: 'security',
  agentName: 'Security',
  state: 'suggested',
  file: 'src/app.ts',
  line: 1,
  endLine: 1,
  body: '**Title**\n\nBody.',
  suggestedFix: null,
  anchoredSha: 'h'.repeat(40),
  onDiff: true,
  stale: false,
  githubCommentId: null,
  duplicateOfDraftId: null,
  duplicateOfThreadId: null,
  followUp: null,
  yours: false,
  duplicateOf: null,
  dismissedBefore: false,
  thread: null,
  ...over,
});

export const aRun = (over: Partial<AgentRun> = {}): AgentRun => ({
  id: 1,
  sessionId: 1,
  agentKey: 'security',
  name: 'Security',
  model: 'opus',
  status: 'working',
  step: null,
  verdict: null,
  startedAt: '2026-11-28T12:00:00.000Z',
  finishedAt: null,
  inputTokens: 0,
  freshInputTokens: null,
  cacheReadTokens: null,
  cacheCreationTokens: null,
  numTurns: null,
  outputTokens: 0,
  costUsd: null,
  summary: null,
  error: null,
  extraInstructions: null,
  headSha: null,
  provider: null,
  findings: [],
  rulesUsed: [],
  rulesSent: [],
  ...over,
});

export const aFeedRun = (over: Partial<FeedRun> = {}): FeedRun => ({
  id: 1,
  agentKey: 'security',
  status: 'working',
  ...over,
});

export const aReviewComment = (over: Partial<ReviewComment> = {}): ReviewComment => ({
  id: 1,
  runId: 1,
  agent: { key: 'security', name: 'Security' },
  file: 'src/app.ts',
  line: 10,
  endLine: null,
  severity: 'major',
  title: 'Null check missing',
  body: '**Null check missing**\n\nThe value can be null here.',
  suggestedFix: null,
  duplicate: false,
  source: { provider: 'claude', model: null, rules: [], runTokens: 'unknown' },
  ...over,
});

export const aFeedHolding = (comments: ReviewComment[], runs: FeedRun[] = []): CommentFeed => {
  const feed = commentFeed(runs);
  for (const comment of comments) feed.add({ type: 'comment', comment });
  return feed;
};

export const aChangedFile = (over: Partial<ChangedFile> = {}): ChangedFile => ({
  path: 'src/app.ts',
  oldPath: null,
  status: 'modified',
  additions: 1,
  deletions: 1,
  binary: false,
  hunks: [],
  ...over,
});

export const aChangedFileAt = (path: string, line: number): ChangedFile =>
  aChangedFile({ path, hunks: [{ oldStart: line, oldLines: 2, newStart: line, newLines: 3 }] });

// An unresolved thread on a line of the PR's version of the file.
export const aThread = (over: Partial<ReviewThread> = {}): ReviewThread => ({
  id: '1',
  nodeId: 'PRRT_1',
  resolved: false,
  fileLevel: false,
  path: 'src/app.ts',
  line: 1,
  startLine: null,
  side: 'RIGHT',
  outdated: false,
  comments: [
    {
      id: '1',
      author: 'octocat',
      body: 'Why?',
      createdAt: '2026-11-27T10:00:00Z',
      url: 'https://github.com/acme/widgets/pull/7#discussion_r1',
    },
  ],
  ...over,
});

export const aDraftsApi = (): DraftsApi => ({
  drafts: [],
  suppressed: [],
  followUps: [],
  restore: () => Promise.resolve(),
  loadError: null,
  loaded: true,
  reload: () => {},
  add: () => Promise.resolve(aDraft()),
  acceptEdit: () => Promise.resolve(),
  setState: () => Promise.resolve(),
  remove: () => Promise.resolve(),
});

// No rebase under way.
export const aRebase = (): Rebase => ({
  busy: false,
  error: null,
  start: () => Promise.resolve(),
  dismiss: () => Promise.resolve(),
});

export const aReviewFocus = (over: Partial<ReviewFocus> = {}): ReviewFocus => ({
  current: null,
  code: null,
  reveal: null,
  full: false,
  split: true,
  expanded: null,
  expand: () => {},
  canJump: () => false,
  select: () => {},
  jumpTo: () => {},
  origin: null,
  follow: () => {},
  explainJump: () => ({ canJump: () => false, jumpTo: () => {} }),
  reopen: null,
  back: () => {},
  reopened: () => {},
  dismissBack: () => {},
  explainStarted: () => {},
  openInCodeView: () => {},
  isShowing: () => false,
  close: () => {},
  next: () => {},
  prev: () => {},
  decide: async () => {},
  saveAndAccept: async () => {},
  open: () => {},
  openFull: () => {},
  toggleFull: () => {},
  ...over,
});
