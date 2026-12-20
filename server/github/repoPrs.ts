import { errorMessage } from '../../shared/errors';
import {
  type GitHub,
  type MyPr,
  PrNotFound,
  type PrPage,
  type PrSummary,
  type RepoPrs,
  type RepoRow,
} from './github';
import { feedbackWaiting } from './reviewThreads';

export class PrLookupFailed extends Error {}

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

export async function searchPrs(github: GitHub, repo: RepoRow, q: string): Promise<PrPage> {
  const number = /^#?(\d+)$/.exec(q)?.[1];
  if (number !== undefined) {
    const pr = await github.pr(repo, Number(number)).catch((e: unknown) => {
      if (e instanceof PrNotFound) return null;
      throw new PrLookupFailed(`Could not look up PR #${number} on GitHub: ${errorMessage(e)}`, {
        cause: e,
      });
    });
    return pr?.open === true ? { prs: [prSummary(pr)], total: 1 } : { prs: [], total: 0 };
  }
  const [found, open] = await Promise.all([github.openPrs(repo, { q }), github.openPrs(repo, {})]);
  const text = q.toLowerCase();
  const shown = new Set(found.prs.map((pr) => pr.number));
  const inTitle = open.prs.filter(
    (pr) => !shown.has(pr.number) && pr.title.toLowerCase().includes(text),
  );
  return { prs: [...found.prs, ...inTitle], total: found.total + inTitle.length };
}
