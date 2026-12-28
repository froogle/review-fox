import { describe, expect, it } from 'vitest';

import type { Session } from '../sessions/session';
import type { Reviewer } from './reviewers';
import { chosenReviewers, ReviewersError } from './sources';

const session: Session = {
  id: 1,
  kind: 'pr',
  repo: '',
  prNumber: 1,
  title: '',
  baseSha: 'b',
  headSha: 'h',
  worktreePath: '',
  status: 'open',
  createdAt: '',
  closedAt: null,
  steps: [],
  error: null,
  worktreeOk: true,
  rebase: null,
  baseRef: null,
  prUrl: null,
};

const reviewer = (key: string): Reviewer => ({
  kind: 'reviewer',
  key,
  name: key,
  model: 'sonnet',
  guidance: `You are the ${key} reviewer.`,
});

const shipped = [reviewer('security'), reviewer('domain')];
const keys = (list: Reviewer[]) => list.map((r) => r.key);

const notAReviewer = reviewer('docs');
Reflect.set(notAReviewer, 'kind', 'cartographer');

describe('chosenReviewers', () => {
  it('returns the shipped list unchanged when no function is given', async () => {
    expect(await chosenReviewers(shipped, session)).toBe(shipped);
  });

  it('hands the function the shipped list and the session', async () => {
    const seen: unknown[] = [];
    await chosenReviewers(shipped, session, (list, about) => {
      seen.push(list, about);
      return list;
    });
    expect(seen).toEqual([shipped, { session }]);
  });

  it('drops a reviewer the function filters out', async () => {
    const chosen = await chosenReviewers(shipped, session, (list) =>
      list.filter((r) => r.key !== 'security'),
    );
    expect(keys(chosen)).toEqual(['domain']);
  });

  it('keeps an appended reviewer, in the order returned', async () => {
    const chosen = await chosenReviewers(shipped, session, (list) => [
      reviewer('accessibility'),
      ...list,
    ]);
    expect(keys(chosen)).toEqual(['accessibility', 'security', 'domain']);
  });

  it('awaits an async function', async () => {
    const chosen = await chosenReviewers(shipped, session, async (list) => [
      ...list,
      reviewer('docs'),
    ]);
    expect(keys(chosen)).toEqual(['security', 'domain', 'docs']);
  });

  it('allows an empty list', async () => {
    expect(await chosenReviewers(shipped, session, () => [])).toEqual([]);
  });

  it.each([
    ['a key with capitals', [reviewer('Docs')]],
    ['a key with spaces', [reviewer('my docs')]],
    ['an empty key', [reviewer('')]],
    ['two caller reviewers with one key', [reviewer('docs'), reviewer('docs')]],
    ['a caller reviewer reusing a shipped key', [...shipped, reviewer('security')]],
    ['the cartographer key', [reviewer('cartographer')]],
    ['the follow-up key', [reviewer('follow-up')]],
    ['an entry that is not a reviewer', [notAReviewer]],
  ])('rejects with ReviewersError for %s', async (_case, list) => {
    await expect(chosenReviewers(shipped, session, () => list)).rejects.toBeInstanceOf(
      ReviewersError,
    );
  });
});
