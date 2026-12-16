import type { GitHub, MyPr, PrPage, PrSummary, RepoPrs, RepoRow } from './github';
import { feedbackWaiting } from './reviewThreads';

const summary = ({ threads: _, ...pr }: MyPr): PrSummary => pr;
const prSummary = ({
  number,
  title,
  author,
  additions,
  deletions,
  changedFiles,
  isDraft,
}: PrSummary): PrSummary => ({
  number,
  title,
  author,
  additions,
  deletions,
  changedFiles,
  isDraft,
});

// The repo page's three lists (#76): the viewer's open PRs come with their threads from one call,
// which gives both the feedback-waiting list and the list of all of them; the review requests
// come from a search.
export async function repoPrs(github: GitHub, repo: RepoRow): Promise<RepoPrs> {
  const [mine, requested, viewer] = await Promise.all([
    github.myPrs(repo),
    github.openPrs(repo, { requested: true }),
    github.viewer(repo),
  ]);
  return {
    feedbackWaiting: mine.prs
      .filter((pr) => pr.threads.some((t) => feedbackWaiting(t, viewer)))
      .map(summary),
    mine: { prs: mine.prs.map(summary), total: mine.total },
    requested,
  };
}

// The repo page's search (#76): open PRs by author or title words, or a number (`8` or `#8`).
// GitHub's text search doesn't reliably match a number, so the PR is looked up directly, and
// shown if open; if that lookup fails (no such PR), the text search answers.
export async function searchPrs(github: GitHub, repo: RepoRow, q: string): Promise<PrPage> {
  const number = /^#?(\d+)$/.exec(q)?.[1];
  if (number !== undefined) {
    const pr = await github.pr(repo, Number(number)).catch(() => null);
    if (pr) return pr.open ? { prs: [prSummary(pr)], total: 1 } : { prs: [], total: 0 };
  }
  return github.openPrs(repo, { q });
}
