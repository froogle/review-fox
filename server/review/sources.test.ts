import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CARTOGRAPHER } from '../diagram/cartographer';
import { openDb } from '../infra/db';
import { exec } from '../infra/exec';
import type { Session } from '../sessions/session';
import { fakeGitHub, fakePr } from '../testing/fakeGitHub';
import { makeFixtureRepo, makeTempHome } from '../testing/fixtures';
import { openTestSession } from '../testing/testApp';
import { reviewPlan } from './plan';
import { renderRules } from './prompt';
import type { Reviewer } from './reviewers';
import { type DiscoveredRules, discoverRules, type ReviewerRules, type Rule } from './rules';
import { type ChooseRules, chosenReviewers, chosenRules, ReviewersError } from './sources';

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
  it('hands the function the shipped list and the session', async () => {
    const seen: unknown[] = [];
    await chosenReviewers(shipped, session, (list, about) => {
      seen.push(list, about);
      return list;
    });
    expect(seen).toEqual([shipped, { session }]);
  });

  it('keeps an added reviewer, in the order returned', async () => {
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

  it('leaves the list it was given unchanged, and returns an added reviewer as given', async () => {
    const given = [reviewer('security'), reviewer('domain')];
    const before = structuredClone(given);
    const added = reviewer('docs');
    const chosen = await chosenReviewers(given, session, (list) => {
      list.shift();
      for (const r of list) r.guidance = 'edited';
      list.push(added);
      return list;
    });
    expect(given).toEqual(before);
    expect(chosen.at(-1)).toBe(added);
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

const rule = (name: string): Rule => ({
  name,
  source: 'project',
  tier: 'pr-review',
  content: `${name} rule`,
});

const table: Record<string, ReviewerRules> = {
  security: {
    rules: [rule('default/security/a.md'), rule('AGENTS.md')],
    missing: null,
    skipped: [],
  },
  domain: { rules: [], missing: 'No domain rules found.', skipped: [] },
};
const discovered: DiscoveredRules = {
  forReviewer: (key) => table[key] ?? { rules: [rule('AGENTS.md')], missing: null, skipped: [] },
};
const ruleKeys = ['security', 'domain'];
const ruleNames = (rules: ReviewerRules) => rules.rules.map((r) => r.name);

describe('chosenRules', () => {
  it("asks the function once per key, with that key's given rules and the session", async () => {
    const calls: unknown[] = [];
    await chosenRules(discovered, ruleKeys, session, (given, about) => {
      calls.push([given, about]);
      return given;
    });
    expect(calls).toEqual([
      [table['security'], { agentKey: 'security', session }],
      [table['domain'], { agentKey: 'domain', session }],
    ]);
  });

  it.each([
    ['clears', null],
    ['sets', 'Nothing to check against.'],
  ])('%s missing when the function says so', async (_case, missing) => {
    const chosen = await chosenRules(discovered, ruleKeys, session, (s) => ({
      ...s,
      rules: [rule('caller/domain.md')],
      missing,
    }));
    expect(chosen.forReviewer('domain').missing).toBe(missing);
  });

  it('awaits an async function', async () => {
    const chosen = await chosenRules(discovered, ruleKeys, session, async (s) => ({
      ...s,
      rules: [rule('caller/async.md')],
    }));
    expect(ruleNames(chosen.forReviewer('security'))).toEqual(['caller/async.md']);
  });

  it.each<[string, ChooseRules]>([
    [
      'throws',
      () => {
        throw new Error('rules failed');
      },
    ],
    ['rejects', () => Promise.reject(new Error('rules failed'))],
  ])('rejects when the function %s', async (_case, choose) => {
    await expect(chosenRules(discovered, ruleKeys, session, choose)).rejects.toThrow(
      'rules failed',
    );
  });

  it('still sends the command that reads an ADR when the function rebuilds each rule', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-fox-sources-'));
    try {
      const fixture = await makeFixtureRepo(dir, join(dir, 'repo'), 7, {
        baseFiles: { 'docs/adr/0001-db.md': '# Use Postgres\n' },
      });
      const found = await discoverRules(exec, fixture.path, fixture.baseSha);

      const chosen = await chosenRules(found, ['security'], session, (given) => ({
        ...given,
        rules: given.rules.map(({ name, source, tier, content }) => ({
          name,
          source,
          tier,
          content,
        })),
      }));

      expect(renderRules(chosen.forReviewer('security'))).toContain(
        `git show '${fixture.baseSha}:docs/adr/0001-db.md'`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('asks the function for the Cartographer too, and sends only the rule it adds', async () => {
    const { tmp, home, root, remove } = makeTempHome();
    const fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 7, {
      baseFiles: { 'AGENTS.md': 'Project rules.\n' },
    });
    const github = fakeGitHub({ prs: [fakePr()] });
    const { app, session: opened } = await openTestSession(
      { home, roots: [root], github },
      fixture.path,
    );
    const db = openDb(home);
    try {
      const addMapRule: ChooseRules = (given, { agentKey }) =>
        agentKey === 'cartographer'
          ? { ...given, rules: [...given.rules, rule('caller/map.md')] }
          : given;
      const plan = await reviewPlan({ db, exec, github }, opened, { rules: addMapRule });

      const brief = await plan.brief(CARTOGRAPHER);

      expect(ruleNames(brief.rules)).toEqual(['caller/map.md']);
      expect(brief.prompt).toContain('caller/map.md rule');
    } finally {
      db.close();
      await app.close();
      remove();
    }
  });

  it('keeps the discovered rules unchanged when the function edits what it is given', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-fox-sources-'));
    try {
      const fixture = await makeFixtureRepo(dir, join(dir, 'repo'), 7, {
        baseFiles: { 'AGENTS.md': 'Project rules.\n' },
      });
      const fresh = () => discoverRules(exec, fixture.path, fixture.baseSha);
      const before = (await fresh()).forReviewer('performance');

      const chosen = await chosenRules(await fresh(), ['security'], session, (given) => {
        for (const r of given.rules) r.content = 'edited';
        given.skipped.push('edited.md');
        return given;
      });

      expect(chosen.forReviewer('performance')).toEqual(before);
      expect((await fresh()).forReviewer('security').rules.map((r) => r.content)).not.toContain(
        'edited',
      );
      expect((await fresh()).forReviewer('performance')).toEqual(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
