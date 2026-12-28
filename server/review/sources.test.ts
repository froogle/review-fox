import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { exec } from '../infra/exec';
import type { Session } from '../sessions/session';
import { runGit } from '../testing/fixtures';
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

const rule = (name: string, content = `${name} rule`): Rule => ({
  name,
  source: 'project',
  tier: 'pr-review',
  content,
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
  it('returns the discovered rules as they are when no function is given', async () => {
    expect(await chosenRules(discovered, ruleKeys, session)).toBe(discovered);
  });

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

  it('does not ask again when a key is looked up more than once', async () => {
    let calls = 0;
    const chosen = await chosenRules(discovered, ruleKeys, session, (given) => {
      calls += 1;
      return given;
    });
    chosen.forReviewer('security');
    chosen.forReviewer('security');
    chosen.forReviewer('domain');
    expect(calls).toBe(2);
  });

  it.each<[string, ChooseRules, string[]]>([
    [
      'drops a rule',
      (s) => ({ ...s, rules: s.rules.filter((r) => r.name !== 'default/security/a.md') }),
      ['AGENTS.md'],
    ],
    [
      'adds a rule',
      (s) => ({ ...s, rules: [...s.rules, rule('caller/extra.md')] }),
      ['default/security/a.md', 'AGENTS.md', 'caller/extra.md'],
    ],
    ['replaces all rules', (s) => ({ ...s, rules: [rule('caller/only.md')] }), ['caller/only.md']],
  ])('serves the rules when the function %s', async (_case, choose, expected) => {
    const chosen = await chosenRules(discovered, ruleKeys, session, choose);
    expect(ruleNames(chosen.forReviewer('security'))).toEqual(expected);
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

  it('serves the given rules for a key it was not given', async () => {
    const chosen = await chosenRules(discovered, ruleKeys, session, () => ({
      rules: [],
      missing: null,
      skipped: [],
    }));
    expect(chosen.forReviewer('docs')).toEqual(discovered.forReviewer('docs'));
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

  it('keeps the discovered rules unchanged when the function edits what it is given', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'review-fox-sources-'));
    try {
      await runGit(repo, 'init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'AGENTS.md'), 'Project rules.\n');
      await runGit(repo, 'add', '-A');
      await runGit(
        repo,
        '-c',
        'user.email=t@example.com',
        '-c',
        'user.name=T',
        'commit',
        '-q',
        '-m',
        'c',
      );
      const base = (await exec('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
      const fresh = () => discoverRules(exec, repo, base);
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
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('serves a very large caller rule whole', async () => {
    const content = 'x'.repeat(500_000);
    const chosen = await chosenRules(discovered, ruleKeys, session, (s) => ({
      ...s,
      rules: [rule('caller/large.md', content)],
    }));
    expect(chosen.forReviewer('security').rules[0]?.content).toBe(content);
  });
});
