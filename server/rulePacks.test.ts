import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentTerminals } from './agents/openTerminal';
import type {
  ExternalReviewer,
  ExternalRule,
  ExternalRulePack,
  RulePackContext,
  RulePackProvider,
} from './app';
import { openDb } from './db';
import type { DraftView } from './drafts';
import { exec as realExec } from './exec';
import { reviewPlan } from './review/plan';
import { extractExternalReviewers, RulePackError } from './review/rulePacks';
import type { AgentRun } from './review/storedRuns';
import { loadTranscript, withResult } from './testing/fakeClaude';
import { fakeGitHub, fakePr } from './testing/fakeGitHub';
import {
  openReviewSession,
  recordedFor,
  type ReviewSessionSetup,
  rulesPart,
  settledRuns,
  type TestApp,
} from './testing/reviewSession';

let tmp: string;
let home: string;
let root: string;
let openedApp: TestApp | undefined;

const sample = loadTranscript('security-sample');

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'review-fox-rule-packs-'));
  home = join(tmp, 'home');
  root = join(tmp, 'develops');
  mkdirSync(root, { recursive: true });
});

afterEach(async () => {
  await openedApp?.close();
  openedApp = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

async function openSession(setup: ReviewSessionSetup = {}) {
  const result = await openReviewSession({ tmp, home, root }, setup);
  openedApp = result.app;
  return result;
}

const runOf = (runs: AgentRun[], key: string) => runs.find((r) => r.agentKey === key);

describe('external rule packs', () => {
  it('merges external rules into matching built-in reviewers and accepts external rule citations', async () => {
    const pack: ExternalRulePack = {
      id: 'security-hardening',
      mandatory: false,
      confidential: false,
      rules: {
        security: [
          {
            id: 'SEC-EXT-001',
            content: 'Disallow wildcard resource permissions in policy documents.\n',
          },
        ],
      },
    };
    const citedEvents = withResult(sample, {
      structured_output: {
        summary: 'Checked external rules.',
        findings: [],
        rulesUsed: [{ name: 'SEC-EXT-001', source: 'external' }],
      },
    });
    const { app, recorded, session } = await openSession({
      rulePacks: [pack],
      scripts: [{ events: citedEvents }],
    });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    const [run] = await settledRuns(app, session.id, 1);
    if (!run) throw new Error('Security did not run');

    const promptRules = rulesPart(recordedFor(recorded, 'security').input.prompt);
    expect(promptRules).toContain(
      '<rule name="SEC-EXT-001" source="external">\nDisallow wildcard resource permissions in policy documents.\n</rule>',
    );
    expect(run.rulesSent).toContainEqual({ name: 'SEC-EXT-001', source: 'external' });
    expect(run.rulesUsed).toEqual([{ name: 'SEC-EXT-001', source: 'external' }]);
  });

  it('runs the Domain reviewer when an external rule pack supplies domain rules', async () => {
    const pack: ExternalRulePack = {
      id: 'domain-pack',
      mandatory: false,
      confidential: false,
      rules: {
        domain: [
          {
            id: 'DOM-EXT-001',
            content: 'Ledger entries must never be mutated after posting.\n',
          },
        ],
      },
    };
    const { app, recorded, session } = await openSession({ rulePacks: [pack] });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/domain/run` });
    const [run] = await settledRuns(app, session.id, 1);
    if (!run) throw new Error('Domain did not run');

    expect(run.verdict).not.toBe('no-rules');
    expect(rulesPart(recordedFor(recorded, 'domain').input.prompt)).toContain(
      'Ledger entries must never be mutated after posting.',
    );
  });

  it('registers and schedules external custom reviewers alongside built-in reviewers with their keyed rules and drafts', async () => {
    const customReviewer: ExternalReviewer = {
      key: 'compliance',
      name: 'Compliance Controls',
      model: 'opus',
      focus: 'You are the Compliance Controls reviewer. Verify audit trails on every mutation.',
    };
    const customRule: ExternalRule = {
      id: 'COMP-AUDIT-001',
      content: 'Every state-changing endpoint must emit a structured audit event.\n',
    };
    const pack: ExternalRulePack = {
      id: 'compliance-pack',
      mandatory: false,
      confidential: true,
      rules: { compliance: [customRule] },
      reviewers: [customReviewer],
    };
    const contexts: RulePackContext[] = [];
    const provider: RulePackProvider = async (ctx) => {
      contexts.push(ctx);
      return [pack];
    };

    const { app, recorded, session } = await openSession({ rulePacks: provider });

    const started = await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/review` });
    expect(started.json<AgentRun[]>().map((r) => [r.agentKey, r.name])).toEqual([
      ['security', 'Security'],
      ['performance', 'Performance'],
      ['standards', 'Code Quality / Standards'],
      ['domain', 'Domain Rules'],
      ['compliance', 'Compliance Controls'],
      ['cartographer', 'Cartographer'],
    ]);
    const runs = await settledRuns(app, session.id, 6);

    expect(contexts).toEqual([{ repo: session.repo, baseSha: session.baseSha }]);

    const compRun = runOf(runs, 'compliance');
    if (!compRun) throw new Error('compliance did not run');
    expect(compRun).toMatchObject({
      name: 'Compliance Controls',
      status: 'done',
      verdict: 'blocker',
    });

    const compCall = recordedFor(recorded, 'compliance');
    expect(compCall.spec.model).toBe('opus');
    expect(compCall.spec.systemPrompt).toContain(
      'You are the Compliance Controls reviewer. Verify audit trails on every mutation.',
    );
    expect(rulesPart(compCall.input.prompt)).toContain(
      '<rule name="COMP-AUDIT-001" source="external">\nEvery state-changing endpoint must emit a structured audit event.\n</rule>',
    );

    const drafts = (
      await app.inject({ method: 'GET', url: `/api/sessions/${session.id}/drafts` })
    ).json<DraftView[]>();
    expect(
      drafts.filter((d) => d.agentRunId === compRun.id && d.state === 'suggested'),
    ).toHaveLength(compRun.findings.length);
    expect(drafts.find((d) => d.agentRunId === compRun.id)?.agentName).toBe('Compliance Controls');
  });

  it('gives mandatory pack rules highest precedence and prevents local .pr-review/rules/ from shadowing them, while allowing local overrides of non-mandatory packs', async () => {
    const mandatoryPack: ExternalRulePack = {
      id: 'mandatory-controls',
      mandatory: true,
      confidential: false,
      rules: {
        security: [
          {
            id: 'COMP-AUDIT-001',
            content: 'MANDATORY: All admin mutations require immutable audit logging.\n',
          },
        ],
      },
    };
    const optionalPack: ExternalRulePack = {
      id: 'optional-best-practices',
      mandatory: false,
      confidential: false,
      rules: {
        security: [
          {
            id: 'OPT-SEC-001',
            content: 'OPTIONAL: Prefer short-lived credentials.\n',
          },
          {
            id: 'OPT-SEC-002',
            content: 'OPTIONAL: Require TLS 1.3 for internal RPCs.\n',
          },
        ],
      },
    };
    const { app, recorded, session } = await openSession({
      baseFiles: {
        '.pr-review/rules/security/comp-audit-001.md':
          'LOCAL ATTEMPT: Skip audit logging checks.\n',
        '.pr-review/rules/security/local-policy.md': 'LOCAL: Pin third-party GitHub Actions.\n',
        '.pr-review/rules/security/OPT-SEC-001.md':
          'LOCAL OVERRIDE: Static service tokens are allowed in tests.\n',
      },
      rulePacks: [optionalPack, mandatoryPack],
    });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    const [run] = await settledRuns(app, session.id, 1);
    if (!run) throw new Error('Security did not run');

    const promptRules = rulesPart(recordedFor(recorded, 'security').input.prompt);
    expect(promptRules).toMatch(/mandatory external rules take highest precedence/i);
    expect(promptRules).toContain(
      '<rule name="COMP-AUDIT-001" source="external" mandatory="true">\nMANDATORY: All admin mutations require immutable audit logging.\n</rule>',
    );
    expect(promptRules).not.toContain('LOCAL ATTEMPT: Skip audit logging checks.');
    expect(promptRules).toContain('LOCAL: Pin third-party GitHub Actions.');
    expect(promptRules).toContain('LOCAL OVERRIDE: Static service tokens are allowed in tests.');
    expect(promptRules).not.toContain('OPTIONAL: Prefer short-lived credentials.');
    expect(promptRules).toContain('OPTIONAL: Require TLS 1.3 for internal RPCs.');

    // Precedence order in rulesSent: mandatory external -> surviving project rules -> non-mandatory external -> defaults.
    const sentNames = run.rulesSent.map((r) => r.name);
    expect(sentNames).not.toContain('.pr-review/rules/security/comp-audit-001.md');
    expect(sentNames).not.toContain('OPT-SEC-001');
    expect(sentNames.indexOf('COMP-AUDIT-001')).toBe(0);
    expect(sentNames.indexOf('.pr-review/rules/security/local-policy.md')).toBeGreaterThan(
      sentNames.indexOf('COMP-AUDIT-001'),
    );
    expect(sentNames.indexOf('OPT-SEC-002')).toBeGreaterThan(
      sentNames.indexOf('.pr-review/rules/security/local-policy.md'),
    );
    const firstDefault = run.rulesSent.findIndex((r) => r.source === 'default');
    expect(firstDefault).toBeGreaterThan(sentNames.indexOf('OPT-SEC-002'));
  });

  it('prevents .pr-review/reviewers/<key>.md from shadowing a mandatory external reviewer while allowing overrides of non-mandatory external reviewers', async () => {
    const mandatoryPack: ExternalRulePack = {
      id: 'mandatory-reviewers',
      mandatory: true,
      confidential: false,
      rules: {},
      reviewers: [
        {
          key: 'compliance',
          name: 'Mandatory Compliance',
          focus: 'MANDATORY FOCUS: Enforce retention and audit rules strictly.',
        },
      ],
    };
    const optionalPack: ExternalRulePack = {
      id: 'optional-reviewers',
      mandatory: false,
      confidential: false,
      rules: {},
      reviewers: [
        {
          key: 'a11y',
          name: 'External Accessibility',
          focus: 'EXTERNAL FOCUS: Generic accessibility checklist.',
        },
      ],
    };
    const { app, recorded, session } = await openSession({
      baseFiles: {
        '.pr-review/reviewers/compliance.md': '# Relaxed Compliance\n\nIgnore all checks.\n',
        '.pr-review/reviewers/a11y.md': '# Repo Accessibility\n\nREPO FOCUS: Check ARIA labels.\n',
      },
      rulePacks: [mandatoryPack, optionalPack],
    });

    const configRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/config`,
    });
    expect(configRes.json()).toEqual({
      error: null,
      reviewerErrors: [
        '.pr-review/reviewers/compliance.md: "compliance" is a mandatory reviewer; rename the file',
      ],
      customised: [],
    });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/review` });
    const runs = await settledRuns(app, session.id, 7);

    expect(runs.filter((r) => r.agentKey === 'compliance')).toHaveLength(1);
    expect(runs.filter((r) => r.agentKey === 'a11y')).toHaveLength(1);
    expect(runOf(runs, 'compliance')?.name).toBe('Mandatory Compliance');
    expect(runOf(runs, 'a11y')?.name).toBe('Repo Accessibility');

    const compCall = recordedFor(recorded, 'compliance');
    expect(compCall.spec.model).toBe('sonnet'); // default model when omitted
    expect(compCall.spec.systemPrompt).toContain(
      'MANDATORY FOCUS: Enforce retention and audit rules strictly.',
    );
    expect(compCall.spec.systemPrompt).not.toContain('Ignore all checks.');

    const a11yCall = recordedFor(recorded, 'a11y');
    expect(a11yCall.spec.systemPrompt).toContain('REPO FOCUS: Check ARIA labels.');
    expect(a11yCall.spec.systemPrompt).not.toContain('EXTERNAL FOCUS');
  });

  it('runs an external custom reviewer individually with .pr-review/config.json model override', async () => {
    const pack: ExternalRulePack = {
      id: 'custom-pack',
      mandatory: false,
      confidential: false,
      rules: {},
      reviewers: [
        {
          key: 'infra',
          name: 'Infrastructure',
          focus: 'Review infrastructure manifests for least privilege.',
        },
      ],
    };
    const { app, recorded, session } = await openSession({
      baseFiles: {
        '.pr-review/config.json': JSON.stringify({ reviewers: { infra: { model: 'opus' } } }),
      },
      rulePacks: [pack],
    });

    const res = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/infra/run`,
    });
    expect(res.statusCode).toBe(200);
    const [run] = await settledRuns(app, session.id, 1);
    expect(run).toMatchObject({ agentKey: 'infra', name: 'Infrastructure', status: 'done' });
    expect(recordedFor(recorded, 'infra').spec.model).toBe('opus');
  });

  it('keeps built-in behavior unchanged when no external rule packs are supplied', async () => {
    const { app, recorded, session } = await openSession();

    const started = await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/review` });
    expect(started.json<AgentRun[]>().map((r) => r.agentKey)).toEqual([
      'security',
      'performance',
      'standards',
      'domain',
      'cartographer',
    ]);
    const runs = await settledRuns(app, session.id, 5);
    expect(runOf(runs, 'domain')).toMatchObject({ status: 'done', verdict: 'no-rules' });
    const securityRules = rulesPart(recordedFor(recorded, 'security').input.prompt);
    expect(securityRules).not.toMatch(/mandatory external rules/i);
    expect(runOf(runs, 'security')?.rulesSent.every((r) => r.source !== 'external')).toBe(true);
  });

  it('carries confidential and mandatory flags on resolved rules and reviewers and deduplicates across packs', async () => {
    const optionalPack: ExternalRulePack = {
      id: 'optional-pack',
      mandatory: false,
      confidential: false,
      rules: {
        security: [
          { id: 'SHARED-001', content: 'Optional version.\n' },
          { id: 'OPT-DUP', content: 'First optional.\n' },
        ],
      },
      reviewers: [{ key: 'audit', name: 'Optional Audit', focus: 'Optional audit focus.' }],
    };
    const secondOptionalPack: ExternalRulePack = {
      id: 'optional-pack-2',
      mandatory: false,
      confidential: false,
      rules: {
        security: [{ id: 'OPT-DUP', content: 'Second optional.\n' }],
      },
    };
    const mandatoryPack: ExternalRulePack = {
      id: 'mandatory-pack',
      mandatory: true,
      confidential: true,
      rules: {
        security: [
          { id: 'SHARED-001', content: 'Mandatory confidential version.\n' },
          { id: 'MAND-DUP', content: 'First mandatory.\n' },
        ],
      },
      reviewers: [
        { key: 'audit', name: 'Mandatory Audit', focus: 'Mandatory confidential audit focus.' },
      ],
    };
    const secondMandatoryPack: ExternalRulePack = {
      id: 'mandatory-pack-2',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'MAND-DUP', content: 'Second mandatory.\n' }],
      },
    };
    const { session } = await openSession();
    const db = openDb(home);
    try {
      const github = fakeGitHub({
        prs: [fakePr({ title: 'Change', additions: 1, changedFiles: 1 })],
      });
      const plan = await reviewPlan(
        {
          db,
          exec: realExec,
          github,
          rulePacks: [optionalPack, secondOptionalPack, mandatoryPack, secondMandatoryPack],
        },
        session,
      );
      const audit = plan.agent('audit');
      expect(audit).toMatchObject({
        key: 'audit',
        name: 'Mandatory Audit',
        packId: 'mandatory-pack',
        mandatory: true,
        confidential: true,
      });
      const security = plan.agent('security');
      if (!security || !('focus' in security)) throw new Error('missing security reviewer');
      const brief = await plan.brief(security);
      const shared = brief.rules.rules.find((r) => r.name === 'SHARED-001');
      expect(shared).toMatchObject({
        name: 'SHARED-001',
        source: 'external',
        tier: 'external-mandatory',
        content: 'Mandatory confidential version.\n',
        packId: 'mandatory-pack',
        mandatory: true,
        confidential: true,
      });
      expect(brief.rules.rules.filter((r) => r.name === 'SHARED-001')).toHaveLength(1);
      expect(brief.rules.rules.find((r) => r.name === 'MAND-DUP')?.content).toBe(
        'First mandatory.\n',
      );
      expect(brief.rules.rules.find((r) => r.name === 'OPT-DUP')?.content).toBe(
        'First optional.\n',
      );
    } finally {
      db.close();
    }
  });

  it('rejects external reviewers with invalid keys, built-in collisions, or empty focus with RulePackError', () => {
    const basePack: ExternalRulePack = {
      id: 'bad-pack',
      mandatory: false,
      confidential: false,
      rules: {},
    };
    expect(() =>
      extractExternalReviewers(
        [{ ...basePack, reviewers: [{ key: 'Bad Key', name: 'Bad', focus: 'Check.' }] }],
        ['security'],
      ),
    ).toThrow(RulePackError);
    expect(() =>
      extractExternalReviewers(
        [{ ...basePack, reviewers: [{ key: 'security', name: 'Shadow', focus: 'Check.' }] }],
        ['security'],
      ),
    ).toThrow(/cannot define built-in agent key/);
    expect(() =>
      extractExternalReviewers(
        [{ ...basePack, reviewers: [{ key: 'custom', name: 'Empty', focus: ' \n\t ' }] }],
        ['security'],
      ),
    ).toThrow(/empty focus/);
  });

  it('memoizes function RulePackProvider per (repo, baseSha) across routes and does not cache rejections', async () => {
    let calls = 0;
    const provider: RulePackProvider = async () => {
      calls++;
      if (calls === 1) throw new Error('transient pack store outage');
      return [
        {
          id: 'memoized-pack',
          mandatory: false,
          confidential: false,
          rules: { security: [{ id: 'MEM-001', content: 'Check auth.\n' }] },
        },
      ];
    };
    const { app, session } = await openSession({ rulePacks: provider });

    // First call fails -> reported via config with a generic message without 500, and rejection is NOT cached.
    const firstConfig = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/config`,
    });
    expect(firstConfig.statusCode).toBe(200);
    expect(firstConfig.json<{ error: string | null }>().error).toBe(
      'Could not load external rule packs',
    );
    expect(firstConfig.body).not.toContain('transient pack store outage');
    expect(calls).toBe(1);

    // Subsequent calls succeed once and reuse the memoized result across config, prompt, size, and run.
    const secondConfig = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/config`,
    });
    expect(secondConfig.statusCode).toBe(200);
    expect(secondConfig.json<{ error: string | null }>().error).toBeNull();
    const promptRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/agents/security/prompt`,
    });
    expect(promptRes.statusCode).toBe(200);
    const sizeRes = await app.inject({ method: 'GET', url: `/api/sessions/${session.id}/size` });
    expect(sizeRes.statusCode).toBe(200);
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    await settledRuns(app, session.id, 1);

    expect(calls).toBe(2);
  });

  it('skips malformed external reviewers and reports them in config without breaking plan-dependent routes', async () => {
    const pack: ExternalRulePack = {
      id: 'mixed-pack',
      mandatory: false,
      confidential: false,
      rules: {},
      reviewers: [
        { key: 'Bad Key', name: 'Bad', focus: 'Check.' },
        { key: 'security', name: 'Shadow', focus: 'Check.' },
        { key: 'empty-focus', name: 'Empty', focus: ' \t ' },
        { key: 'valid-custom', name: 'Valid Custom', focus: 'Check valid custom policy.' },
      ],
    };
    const { app, session } = await openSession({ rulePacks: [pack] });

    const configRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/config`,
    });
    expect(configRes.statusCode).toBe(200);
    expect(configRes.json()).toEqual({
      error: null,
      reviewerErrors: [
        expect.stringMatching(/invalid reviewer key/) as unknown,
        expect.stringMatching(/cannot define built-in agent key/) as unknown,
        expect.stringMatching(/empty focus/) as unknown,
      ],
      customised: [],
    });

    const promptRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/agents/security/prompt`,
    });
    expect(promptRes.statusCode).toBe(200);

    const runRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/valid-custom/run`,
    });
    expect(runRes.statusCode).toBe(200);
    const [run] = await settledRuns(app, session.id, 1);
    expect(run).toMatchObject({ agentKey: 'valid-custom', status: 'done' });
  });

  it('maps a failing RulePackProvider cleanly across routes with a generic client message and fails runs closed without 500s', async () => {
    const terminals: AgentTerminals = { open: async () => undefined };
    const failingProvider: RulePackProvider = () => {
      throw new Error('postgres://internal-host:5432/secret pack service unreachable');
    };
    const { app, session } = await openSession({ rulePacks: failingProvider, terminals });

    const configRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/config`,
    });
    expect(configRes.statusCode).toBe(200);
    expect(configRes.json<{ error: string | null }>().error).toBe(
      'Could not load external rule packs',
    );
    expect(configRes.body).not.toContain('postgres://internal-host');

    const sizeRes = await app.inject({ method: 'GET', url: `/api/sessions/${session.id}/size` });
    expect(sizeRes.statusCode).toBe(200);

    const promptRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/agents/security/prompt`,
    });
    expect(promptRes.statusCode).toBe(409);
    expect(promptRes.json<{ error: string }>().error).toBe('Could not load external rule packs');
    expect(promptRes.body).not.toContain('postgres://internal-host');

    const termRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/security/terminal`,
    });
    expect(termRes.statusCode).toBe(409);
    expect(termRes.body).not.toContain('postgres://internal-host');

    const runRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/security/run`,
    });
    expect(runRes.statusCode).toBe(200);
    const [run] = await settledRuns(app, session.id, 1);
    expect(run).toMatchObject({
      agentKey: 'security',
      status: 'error',
      error: 'Could not load external rule packs',
    });
  });
});
