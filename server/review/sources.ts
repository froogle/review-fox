import { CARTOGRAPHER } from '../diagram/cartographer';
import type { Session } from '../sessions/session';
import { isReviewerKey } from './extraReviewers';
import { FOLLOW_UP } from './followUp';
import type { Reviewer } from './reviewers';
import type { DiscoveredRules, ReviewerRules } from './rules';

export type ChooseReviewers = (
  shipped: Reviewer[],
  about: { session: Session },
) => Reviewer[] | Promise<Reviewer[]>;

export type ChooseRules = (
  shipped: ReviewerRules,
  about: { agentKey: string; session: Session },
) => ReviewerRules | Promise<ReviewerRules>;

export interface ReviewSources {
  reviewers?: ChooseReviewers;
  rules?: ChooseRules;
}

export class ReviewersError extends Error {}

const RESERVED = new Set<string>([CARTOGRAPHER.key, FOLLOW_UP.key]);

function problemWith(reviewer: Reviewer, seen: Set<string>): string | null {
  const { key } = reviewer;
  const kind = reviewer.kind as string;
  if (kind !== 'reviewer') return `"${key}" has kind "${kind}", not "reviewer"`;
  if (!isReviewerKey(key)) return `"${key}" is not a lowercase key (letters, digits, "-" or "_")`;
  if (RESERVED.has(key)) return `"${key}" is a built-in agent`;
  if (seen.has(key)) return `"${key}" appears more than once`;
  return null;
}

export async function chosenReviewers(
  shipped: Reviewer[],
  session: Session,
  choose?: ChooseReviewers,
): Promise<Reviewer[]> {
  if (!choose) return shipped;
  const chosen = await choose(structuredClone(shipped), { session });
  const seen = new Set<string>();
  for (const reviewer of chosen) {
    const problem = problemWith(reviewer, seen);
    if (problem !== null) throw new ReviewersError(`Reviewer ${problem}`);
    seen.add(reviewer.key);
  }
  return chosen;
}

export async function chosenRules(
  discovered: DiscoveredRules,
  keys: string[],
  session: Session,
  choose?: ChooseRules,
): Promise<DiscoveredRules> {
  if (!choose) return discovered;
  const chosen = await Promise.all(
    keys.map(async (agentKey) => {
      const given = structuredClone(discovered.forReviewer(agentKey));
      return [agentKey, await choose(given, { agentKey, session })] as const;
    }),
  );
  const table = new Map<string, ReviewerRules>(chosen);
  return { forReviewer: (key) => table.get(key) ?? discovered.forReviewer(key) };
}
