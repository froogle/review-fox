import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type Db, openDb } from '../infra/db';
import { type Exec, exec as realExec } from '../infra/exec';
import { getSession } from '../sessions/sessionStore';
import { type FakeGitHub, fakeGitHub, fakePr } from '../testing/fakeGitHub';
import { listAgents, makeFixtureRepo, makeTempHome, waitUntil } from '../testing/fixtures';
import { openTestSession } from '../testing/testApp';
import { ConfigError } from './config';
import { FOLLOW_UP } from './followUp';
import { reviewPlan } from './plan';
import { OverrideError, saveOverride } from './promptOverrides';
import type { Reviewer } from './reviewers';
import { type ChooseReviewers, type ChooseRules, ReviewersError } from './sources';

// The Review plan: a session's agents, repo config and review context, resolved once.

let tmp: string;
let home: string;
let root: string;
let removeTmp: () => void;
// What the last openSession opened, closed after each test.
let openedDb: Db | undefined;
let openedApp: FastifyInstance | undefined;

beforeEach(() => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
});

afterEach(async () => {
  await openedApp?.close();
  openedApp = undefined;
  openedDb?.close();
  removeTmp();
});

const EXTRA = { '.pr-review/reviewers/a11y.md': '# Accessibility\n\nCheck labels.\n' };

// An open PR session over a fixture repo; `exec` counts every git call made after it opened.
async function openSession(baseFiles: Record<string, string> = EXTRA) {
  const github = fakeGitHub({
    prs: [fakePr({ title: 'Change', closingIssues: [{ number: 3, url: 'https://x/issues/3' }] })],
  });
  github.issues.set('https://x/issues/3', { title: 'Bug', body: 'It breaks' });
  const fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 7, { baseFiles });
  const { app, session: opened } = await openTestSession(
    { home, roots: [root], github },
    fixture.path,
  );
  openedApp = app;
  const db = openDb(home);
  openedDb = db;
  const gitCalls: string[][] = [];
  const exec: Exec = (cmd, args, o) => {
    gitCalls.push(args);
    return realExec(cmd, args, o);
  };
  const session = await getSession(db, opened.id);
  if (!session) throw new Error(`no session ${opened.id}`);
  return { app, db, github, exec, gitCalls, session };
}

const ops = (calls: FakeGitHub['calls'], op: string) => calls.filter((c) => c.op === op).length;

describe('reviewPlan', () => {
  it('lists the built-in reviewers, the extra reviewers, then the Cartographer, each found by key', async () => {
    const { db, github, exec, session } = await openSession();
    const plan = await reviewPlan({ db, exec, github }, session);
    expect(plan.agents.map((a) => a.key)).toEqual([
      'security',
      'performance',
      'standards',
      'domain',
      'a11y',
      'cartographer',
    ]);
    expect(plan.agent('a11y')?.name).toBe('Accessibility');
    expect(plan.agent('cartographer')?.name).toBe('Cartographer');
    expect(plan.agent('nope')).toBeUndefined();
  });

  it('parses the config with the extra reviewers as known keys, and reports files that are not reviewers', async () => {
    const { db, github, exec, session } = await openSession({
      ...EXTRA,
      '.pr-review/reviewers/security.md': 'Shadowing a built-in.\n',
      '.pr-review/config.json': JSON.stringify({ reviewers: { a11y: { model: 'haiku' } } }),
    });
    const plan = await reviewPlan({ db, exec, github }, session);
    expect(plan.config).toEqual({
      ok: true,
      config: expect.objectContaining({ reviewers: { a11y: { model: 'haiku' } } }) as unknown,
    });
    expect(plan.reviewerErrors).toEqual([
      '.pr-review/reviewers/security.md: "security" is a built-in agent; rename the file',
    ]);
    const a11y = plan.agent('a11y');
    if (!a11y) throw new Error('no a11y agent');
    expect((await plan.brief(a11y)).spec.model).toBe('haiku');
  });

  it('gathers the review context once for every agent briefed from it', async () => {
    const { db, github, exec, session } = await openSession();
    const before = github.calls.length;
    const plan = await reviewPlan({ db, exec, github }, session);
    const briefs = new Map(
      await Promise.all(plan.agents.map(async (a) => [a.key, await plan.brief(a)] as const)),
    );
    const calls = github.calls.slice(before);
    expect(ops(calls, 'pr')).toBe(1);
    expect(ops(calls, 'issue')).toBe(1);
    expect(ops(calls, 'reviewThreads')).toBe(1);
    for (const { prompt } of briefs.values()) expect(prompt).toContain('### Title\nChange');
    for (const key of ['security', 'performance', 'standards', 'domain', 'a11y'])
      expect(briefs.get(key)?.prompt).toContain('#3 Bug');
    // Per agent: its own system prompt, task and rules.
    expect(briefs.get('security')?.spec.systemPrompt).toMatch(/^You are the Security reviewer/);
    expect(briefs.get('a11y')?.spec.systemPrompt).toMatch(/^You are the Accessibility reviewer/);
    expect(briefs.get('cartographer')?.prompt).toMatch(/^Map the system around pull request #7/);
    expect(briefs.get('domain')?.rules.missing).toMatch(/No domain rules found/);
  });

  it('gives the reviewers and the follow-up agent the diff in their prompt as data too (#90), and the Cartographer the changed files', async () => {
    const { db, github, exec, session } = await openSession();
    const plan = await reviewPlan({ db, exec, github }, session);
    const briefs = await Promise.all([...plan.agents, FOLLOW_UP].map((a) => plan.brief(a)));
    const { stdout } = await realExec(
      'git',
      ['diff', '-M', '--no-color', '--no-ext-diff', session.baseSha, session.headSha, '--', '.'],
      { cwd: session.repo },
    );
    const changed = (stdout.match(/^diff --git /gm) ?? []).length;
    expect(changed).toBeGreaterThan(0);
    const withDiff = briefs.filter((brief) => 'diff' in brief);
    const withFiles = briefs.filter((brief) => 'files' in brief);
    expect(withDiff).toHaveLength(plan.agents.length);
    expect(withFiles.map((brief) => brief.files.length)).toEqual([changed]);
    for (const { diff: d, prompt } of withDiff) {
      expect(d.diff).toBe(stdout);
      expect(d.files).toHaveLength(changed);
      expect(prompt.lastIndexOf(d.section)).toBeGreaterThan(0);
      const entries = d.files.map((f) => `${f.entry}\n`);
      for (const entry of entries) expect(d.section).toContain(entry);
    }
  });

  it('reads the extra reviewers once, from the base commit, for agents, config and context', async () => {
    const { db, github, exec, gitCalls, session } = await openSession();
    const plan = await reviewPlan({ db, exec, github }, session);
    await Promise.all(plan.agents.map((a) => plan.brief(a)));
    expect(gitCalls.filter((a) => a.join(' ').includes('.pr-review/reviewers/'))).toEqual([
      ['ls-tree', '--name-only', '-z', `${session.baseSha}:.pr-review/reviewers/`],
      ['show', `${session.baseSha}:.pr-review/reviewers/a11y.md`],
    ]);
  });

  it('tells a built-in reviewer that suggestedFix is bare replacement code, not Markdown (#96)', async () => {
    const { db, github, exec, session } = await openSession();
    const plan = await reviewPlan({ db, exec, github }, session);
    const [security] = plan.agents;
    if (!security) throw new Error('no agents');
    const { systemPrompt } = (await plan.brief(security)).spec;
    expect(systemPrompt).toMatch(
      /`suggestedFix`[^\n]*the exact replacement for lines `line`\.\.`endLine`, as bare code: no fences, no prose/,
    );
    expect(systemPrompt).toMatch(/advice goes in `body`/);
    expect(systemPrompt).not.toMatch(/`suggestedFix` in GitHub Markdown/);
  });

  it('fails every brief with an invalid config, before asking GitHub', async () => {
    const { db, github, exec, session } = await openSession({ '.pr-review/config.json': '{ nope' });
    const before = github.calls.length;
    const plan = await reviewPlan({ db, exec, github }, session);
    expect(plan.config).toEqual({
      ok: false,
      error: expect.stringMatching(/^Invalid \.pr-review\/config\.json/) as unknown,
    });
    const [first] = plan.agents;
    if (!first) throw new Error('no agents');
    await expect(plan.brief(first)).rejects.toBeInstanceOf(ConfigError);
    expect(github.calls).toHaveLength(before);
  });
});

const PRIVACY: Reviewer = {
  kind: 'reviewer',
  key: 'privacy',
  name: 'Privacy',
  model: 'sonnet',
  guidance: 'You are the Privacy reviewer. Look for personal data that leaks.',
};

const EXTRA_PRIVACY = { '.pr-review/reviewers/privacy.md': '# Repo privacy\n\nCheck logs.\n' };

const keysOf = (agents: { key: string }[]) => agents.map((a) => a.key);

const dropSecurityAddPrivacy: ChooseReviewers = (shipped) => [
  ...shipped.filter((r) => r.key !== 'security'),
  PRIVACY,
];

describe('chosen reviewers', () => {
  it('hands the function the built-in reviewers and the repo extras, without the Cartographer or follow-up', async () => {
    const { db, github, exec, session } = await openSession();
    const seen: string[][] = [];
    await reviewPlan({ db, exec, github }, session, {
      reviewers: (shipped) => {
        seen.push(keysOf(shipped));
        return shipped;
      },
    });
    expect(seen).toEqual([['security', 'performance', 'standards', 'domain', 'a11y']]);
  });

  it('keeps the same agents in the same order when the function returns what it was given', async () => {
    const { db, github, exec, session } = await openSession();
    const plain = await reviewPlan({ db, exec, github }, session);
    const same = await reviewPlan({ db, exec, github }, session, { reviewers: (s) => s });
    expect(keysOf(same.agents)).toEqual(keysOf(plain.agents));
  });

  it('accepts a repo config entry for a dropped built-in reviewer', async () => {
    const { db, github, exec, session } = await openSession({
      '.pr-review/config.json': JSON.stringify({ reviewers: { security: { model: 'haiku' } } }),
    });
    const plan = await reviewPlan({ db, exec, github }, session, {
      reviewers: dropSecurityAddPrivacy,
    });
    expect(keysOf(plan.agents)).not.toContain('security');
    expect(plan.config.ok).toBe(true);
  });

  it("applies the repo config entry for an added reviewer's key", async () => {
    const { db, github, exec, session } = await openSession({
      '.pr-review/config.json': JSON.stringify({ reviewers: { privacy: { model: 'haiku' } } }),
    });
    const plan = await reviewPlan({ db, exec, github }, session, {
      reviewers: dropSecurityAddPrivacy,
    });
    const privacy = plan.agent('privacy');
    if (privacy?.kind !== 'reviewer') throw new Error('no privacy reviewer');
    expect((await plan.brief(privacy)).spec.model).toBe('haiku');
  });

  it("makes an added reviewer's prompt editable, and its next brief uses a saved override", async () => {
    const { db, github, exec, session } = await openSession();
    const plan = await reviewPlan({ db, exec, github }, session, {
      reviewers: dropSecurityAddPrivacy,
    });
    const view = plan.promptView('privacy');
    expect(view).toMatchObject({ editable: true, overridden: false, text: PRIVACY.guidance });
    expect(view).not.toHaveProperty('file');
    plan.savePrompt('privacy', 'You are the edited Privacy reviewer.', new Date());
    const privacy = plan.agent('privacy');
    if (privacy?.kind !== 'reviewer') throw new Error('no privacy reviewer');
    expect((await plan.brief(privacy)).spec.systemPrompt).toMatch(
      /^You are the edited Privacy reviewer\./,
    );
  });

  it('rejects with ReviewersError when the caller appends a key a repo extra already has', async () => {
    const { db, github, exec, session } = await openSession(EXTRA_PRIVACY);
    await expect(
      reviewPlan({ db, exec, github }, session, {
        reviewers: (shipped) => [...shipped, PRIVACY],
      }),
    ).rejects.toBeInstanceOf(ReviewersError);
  });

  it("runs the caller's reviewer in place of a repo extra it filtered out by key, with an editable prompt", async () => {
    const { db, github, exec, session } = await openSession(EXTRA_PRIVACY);
    const plan = await reviewPlan({ db, exec, github }, session, {
      reviewers: (shipped) => [...shipped.filter((r) => r.key !== PRIVACY.key), PRIVACY],
    });
    expect(keysOf(plan.agents).filter((k) => k === 'privacy')).toHaveLength(1);
    expect(plan.agent('privacy')).toBe(PRIVACY);
    const view = plan.promptView('privacy');
    expect(view).toMatchObject({ editable: true, text: PRIVACY.guidance });
    expect(view).not.toHaveProperty('file');
  });

  it('keeps a copied repo extra edited in its file, briefed with the copy', async () => {
    const { db, github, exec, session } = await openSession();
    const plan = await reviewPlan({ db, exec, github }, session, {
      reviewers: (shipped) => shipped.map((r) => ({ ...r, model: 'haiku' })),
    });
    expect(plan.promptView('a11y')).toMatchObject({
      editable: false,
      file: '.pr-review/reviewers/a11y.md',
    });
    expect(() => plan.savePrompt('a11y', 'You are edited.', new Date())).toThrow(OverrideError);
    const a11y = plan.agent('a11y');
    if (a11y?.kind !== 'reviewer') throw new Error('no a11y reviewer');
    expect((await plan.brief(a11y)).spec.model).toBe('haiku');
  });

  it("briefs a caller's reviewer that replaces a built-in with the repo's stored override for that key", async () => {
    const { db, github, exec, session } = await openSession();
    saveOverride(db, session.repo, 'security', 'You are the stored Security override.', new Date());
    const own: Reviewer = { ...PRIVACY, key: 'security', name: 'Own security' };
    const plan = await reviewPlan({ db, exec, github }, session, {
      reviewers: (shipped) => [...shipped.filter((r) => r.key !== 'security'), own],
    });
    const security = plan.agent('security');
    if (security?.kind !== 'reviewer') throw new Error('no security reviewer');
    expect(security.name).toBe('Own security');
    expect((await plan.brief(security)).spec.systemPrompt).toMatch(
      /^You are the stored Security override\./,
    );
  });
});

describe('reviewers handed copies', () => {
  const ADDED = ' Also check the caller marker.';
  const appendInPlace: ChooseReviewers = (shipped) => {
    for (const r of shipped) r.guidance += ADDED;
    return shipped;
  };
  const securityPrompt = async (plan: Awaited<ReturnType<typeof reviewPlan>>) => {
    const security = plan.agent('security');
    if (security?.kind !== 'reviewer') throw new Error('no security reviewer');
    return (await plan.brief(security)).spec.systemPrompt;
  };

  it('keeps in-place guidance edits to the build that made them', async () => {
    const { db, github, exec, session } = await openSession();
    await reviewPlan({ db, exec, github }, session, { reviewers: appendInPlace });
    const second = await reviewPlan({ db, exec, github }, session, { reviewers: appendInPlace });
    expect((await securityPrompt(second)).split(ADDED)).toHaveLength(2);
    const plain = await reviewPlan({ db, exec, github }, session);
    expect(await securityPrompt(plain)).not.toContain(ADDED);
    expect(plain.promptView('security')?.text).not.toContain(ADDED);
  });

  it("makes a repo extra's prompt editable when the function edits its guidance in place", async () => {
    const { db, github, exec, session } = await openSession();
    const plan = await reviewPlan({ db, exec, github }, session, {
      reviewers: (shipped) => {
        const a11y = shipped.find((r) => r.key === 'a11y');
        if (a11y) a11y.guidance = 'You are the caller Accessibility reviewer.';
        return shipped;
      },
    });
    const view = plan.promptView('a11y');
    expect(view).toMatchObject({ editable: true });
    expect(view).not.toHaveProperty('file');
    expect(() => plan.savePrompt('a11y', 'You are edited.', new Date())).not.toThrow();
  });

  it('accepts a repo config entry for a reviewer the function splices out of what it was given', async () => {
    const { db, github, exec, session } = await openSession({
      '.pr-review/config.json': JSON.stringify({ reviewers: { security: { model: 'haiku' } } }),
    });
    const plan = await reviewPlan({ db, exec, github }, session, {
      reviewers: (shipped) => {
        shipped.splice(
          shipped.findIndex((r) => r.key === 'security'),
          1,
        );
        return shipped;
      },
    });
    expect(plan.config.ok).toBe(true);
    expect(keysOf(plan.agents)).not.toContain('security');
  });
});

describe('chosen rules', () => {
  it('asks once for each reviewer, the Cartographer and the follow-up agent, however many briefs are built', async () => {
    const { db, github, exec, session } = await openSession();
    const asked: string[] = [];
    const plan = await reviewPlan({ db, exec, github }, session, {
      rules: (shipped, { agentKey }) => {
        asked.push(agentKey);
        return shipped;
      },
    });
    await Promise.all(plan.agents.map((a) => plan.brief(a)));
    await Promise.all(plan.agents.map((a) => plan.brief(a)));
    await plan.pushback();
    expect(asked).toHaveLength(7);
    expect(new Set(asked)).toEqual(
      new Set([
        'security',
        'performance',
        'standards',
        'domain',
        'a11y',
        'cartographer',
        FOLLOW_UP.key,
      ]),
    );
  });

  it("rejects a brief with the function's error when it throws", async () => {
    const { db, github, exec, session } = await openSession();
    const failure = new Error('rules store is down');
    const throwing: ChooseRules = () => {
      throw failure;
    };
    const plan = await reviewPlan({ db, exec, github }, session, { rules: throwing });
    const [first] = plan.agents;
    if (!first) throw new Error('no agents');
    await expect(plan.brief(first)).rejects.toBe(failure);
  });
});

describe('POST /api/sessions/:id/review', () => {
  it('asks GitHub for the PR and its review threads once for all the runs it starts', async () => {
    const { app, github, session } = await openSession();
    const before = github.calls.length;
    const started = (
      await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/review` })
    ).json<unknown>();
    expect(started).toHaveLength(6);
    // No runner: each run fails once its brief is made, so all have gathered context by then.
    await waitUntil(async () => {
      const runs = await listAgents(app, session.id);
      return runs.every((r) => r.status === 'done' || r.status === 'error');
    });
    const calls = github.calls.slice(before);
    expect(ops(calls, 'pr')).toBe(1);
    expect(ops(calls, 'reviewThreads')).toBe(1);
  });
});
