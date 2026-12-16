import type { GitHub, MyPr, PrSummary, RepoPrs, RepoRow } from './github';
import { feedbackWaiting } from './reviewThreads';

const summary = ({ threads: _, ...pr }: MyPr): PrSummary => pr;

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
