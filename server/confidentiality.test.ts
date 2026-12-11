import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createHcRunner } from './agents/hcRunner';
import type { AgentTerminals } from './agents/openTerminal';
import {
  type AgentEvent,
  type AgentInput,
  type AgentRunner,
  type AgentSpec,
  EventQueue,
} from './agents/runner';
import { buildApp, type ExternalRulePack } from './app';
import { openDb } from './db';
import { readStoredJson } from './json';
import { loadTranscript, withResult } from './testing/fakeClaude';
import { fakeGitHub, fakePr } from './testing/fakeGitHub';
import { fakeHc } from './testing/fakeHc';
import { testAppDir } from './testing/fixtures';
import {
  openReviewSession,
  recordedFor,
  type ReviewSessionSetup,
  sessionAgents,
  settledRuns,
  type TestApp,
} from './testing/reviewSession';

let tmp: string;
let home: string;
let root: string;
let openedApp: TestApp | undefined;

const sample = loadTranscript('security-sample');

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'review-fox-confidentiality-'));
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

describe('confidential rule pack redaction', () => {
  it('injects confidential rule prose and custom reviewer prompts in-memory only, omits confidential rules from rules_sent, and preserves opaque public rule IDs in findings and rulesUsed', async () => {
    const secretRuleProse = 'CONFIDENTIAL-RULE-PROSE-9f8e7d: Reject hardcoded admin secrets.';
    const secretFocusProse = 'CONFIDENTIAL-REVIEWER-FOCUS-4c3b2a: Verify retention controls.';
    const confidentialPack: ExternalRulePack = {
      id: 'confidential-controls',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'EXT-SEC-001', content: `${secretRuleProse}\n` }],
        compliance: [{ id: 'EXT-COMP-001', content: `${secretRuleProse} (compliance)\n` }],
      },
      reviewers: [
        {
          key: 'compliance',
          name: 'Compliance Controls',
          focus: secretFocusProse,
        },
      ],
    };
    const publicPack: ExternalRulePack = {
      id: 'public-controls',
      mandatory: false,
      confidential: false,
      rules: {
        security: [{ id: 'PUB-SEC-001', content: 'Prefer parameterised SQL queries.\n' }],
      },
    };
    const secResult = withResult(sample, {
      structured_output: {
        summary: 'Flagged issue matching EXT-SEC-001.',
        findings: [
          {
            severity: 'blocker',
            file: 'feature.ts',
            line: 1,
            title: 'Policy violation (EXT-SEC-001)',
            body: 'Credential handling violates EXT-SEC-001.',
          },
        ],
        rulesUsed: [
          { name: 'EXT-SEC-001', source: 'external' },
          { name: 'PUB-SEC-001', source: 'external' },
        ],
      },
    });
    const compResult = withResult(sample, {
      structured_output: {
        summary: 'Flagged issue matching EXT-COMP-001.',
        findings: [
          {
            severity: 'major',
            file: 'feature.ts',
            line: 1,
            title: 'Retention control missing (EXT-COMP-001)',
            body: 'Missing retention metadata (EXT-COMP-001).',
          },
        ],
        rulesUsed: [{ name: 'EXT-COMP-001', source: 'external' }],
      },
    });

    const { app, recorded, spawn, session } = await openSession({
      baseFiles: { '.pr-review/rules/security/local.md': 'Local security rule.\n' },
      rulePacks: [confidentialPack, publicPack],
      scripts: [{ events: secResult }, { events: compResult }],
    });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/compliance/run` });
    const runs = await settledRuns(app, session.id, 2);

    const secCall = recordedFor(recorded, 'security');
    const compCall = recordedFor(recorded, 'compliance');
    expect(secCall.input.confidential).toBe(true);
    expect(compCall.input.confidential).toBe(true);
    expect(secCall.spec.systemPrompt).toMatch(
      /never quote, reproduce, or paraphrase confidential/i,
    );
    expect(compCall.spec.systemPrompt).toMatch(
      /never quote, reproduce, or paraphrase confidential/i,
    );
    expect(secCall.input.prompt).toContain(secretRuleProse);
    expect(compCall.spec.systemPrompt).toContain(secretFocusProse);
    expect(compCall.input.prompt).toContain(secretRuleProse);

    // CLI backend sends confidential user prompts via stdin, never in process argv.
    expect(spawn.calls).toHaveLength(2);
    for (const call of spawn.calls) {
      expect(call.args.join(' ')).not.toContain(secretRuleProse);
      expect(call.stdin).toContain(secretRuleProse);
    }

    const secRun = runs.find((r) => r.agentKey === 'security');
    const compRun = runs.find((r) => r.agentKey === 'compliance');
    if (!secRun || !compRun) throw new Error('missing expected runs');

    // Confidential rules must be omitted from rulesSent while non-confidential rules remain.
    expect(secRun.rulesSent.map((r) => r.name)).not.toContain('EXT-SEC-001');
    expect(secRun.rulesSent).toContainEqual({
      name: '.pr-review/rules/security/local.md',
      source: 'project',
    });
    expect(secRun.rulesSent).toContainEqual({ name: 'PUB-SEC-001', source: 'external' });
    expect(compRun.rulesSent).toEqual([]);

    // Findings and rulesUsed preserve opaque Public Rule IDs cleanly without any rule prose.
    expect(secRun.rulesUsed).toEqual([
      { name: 'EXT-SEC-001', source: 'external' },
      { name: 'PUB-SEC-001', source: 'external' },
    ]);
    expect(secRun.findings[0]?.title).toContain('EXT-SEC-001');
    expect(compRun.rulesUsed).toEqual([{ name: 'EXT-COMP-001', source: 'external' }]);
    expect(compRun.findings[0]?.body).toContain('EXT-COMP-001');

    // HTTP payload and SQLite rules_sent contain zero confidential prose or entries.
    const serialized = JSON.stringify(runs);
    expect(serialized).not.toContain(secretRuleProse);
    expect(serialized).not.toContain(secretFocusProse);

    const db = openDb(home);
    try {
      const storedRulesSent = db
        .prepare<[], { rules_sent: string | null }>(`SELECT rules_sent FROM agent_runs`)
        .all()
        .map((r) => r.rules_sent ?? '')
        .join('\n');
      expect(storedRulesSent).not.toContain('EXT-SEC-001');
      expect(storedRulesSent).not.toContain('EXT-COMP-001');
      expect(storedRulesSent).not.toContain(secretRuleProse);
      expect(storedRulesSent).not.toContain(secretFocusProse);
    } finally {
      db.close();
    }
  });

  it('rejects viewing, saving, and resetting prompt overrides for a confidential custom reviewer with 403 and zero prompt prose', async () => {
    const secretFocusProse = 'CONFIDENTIAL-CUSTOM-PROMPT-7a6b5c: Enforce internal compliance.';
    const secretRuleProse = 'CONFIDENTIAL-SEC-RULE-1d2e3f: Check key rotation policies.';
    const confidentialPack: ExternalRulePack = {
      id: 'confidential-reviewers',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'EXT-SEC-002', content: `${secretRuleProse}\n` }],
      },
      reviewers: [
        {
          key: 'compliance',
          name: 'Compliance Controls',
          focus: secretFocusProse,
        },
      ],
    };

    const { app, session } = await openSession({ rulePacks: [confidentialPack] });
    const compPromptUrl = `/api/sessions/${session.id}/agents/compliance/prompt`;

    const viewRes = await app.inject({ method: 'GET', url: compPromptUrl });
    expect(viewRes.statusCode).toBe(403);
    expect(viewRes.body).not.toContain(secretFocusProse);
    expect(viewRes.json<{ error: string }>().error).toMatch(/confidential/i);

    const putRes = await app.inject({
      method: 'PUT',
      url: compPromptUrl,
      payload: { text: 'Attempted override' },
    });
    expect(putRes.statusCode).toBe(403);
    expect(putRes.body).not.toContain(secretFocusProse);

    const delRes = await app.inject({ method: 'DELETE', url: compPromptUrl });
    expect(delRes.statusCode).toBe(403);
    expect(delRes.body).not.toContain(secretFocusProse);

    // Built-in reviewer prompt view still works and never exposes confidential rule prose.
    const secRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/agents/security/prompt`,
    });
    expect(secRes.statusCode).toBe(200);
    expect(secRes.body).not.toContain(secretRuleProse);
    expect(secRes.body).not.toContain(secretFocusProse);

    const db = openDb(home);
    try {
      const overrides = db.prepare(`SELECT * FROM prompt_overrides`).all();
      expect(overrides).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('skips transcript persistence and SSE transcript events for confidential runs and returns a redacted response even after restart', async () => {
    const secretRuleProse = 'CONFIDENTIAL-TRANSCRIPT-RULE-88aa: Never expose secret keys.';
    const secretFocusProse = 'CONFIDENTIAL-TRANSCRIPT-FOCUS-99bb: Audit encryption settings.';
    const confidentialPack: ExternalRulePack = {
      id: 'confidential-transcripts',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'EXT-SEC-010', content: `${secretRuleProse}\n` }],
      },
      reviewers: [
        {
          key: 'compliance',
          name: 'Compliance Controls',
          focus: secretFocusProse,
        },
      ],
    };

    const { app, session } = await openSession({
      rulePacks: [confidentialPack],
      scripts: [{ events: sample }, { events: sample }, { events: sample }],
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const sse = await fetch(`${address}/api/sessions/${session.id}/events`);
    if (!sse.body) throw new Error('missing SSE body');
    const reader = sse.body.pipeThrough(new TextDecoderStream()).getReader();
    let sseText = '';
    const readUntil = async (predicate: (buf: string) => boolean) => {
      while (!predicate(sseText)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`SSE stream ended early: ${sseText}`);
        sseText += value;
      }
    };
    await readUntil((buf) => buf.includes('event: runs\ndata: []\n\n'));

    // Start two confidential runs (built-in security with confidential rule, and confidential custom reviewer)
    // plus one non-confidential run (standards).
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/compliance/run` });
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/standards/run` });

    const runs = await settledRuns(app, session.id, 3);
    await readUntil(
      (buf) =>
        buf.includes('"agentKey":"security"') &&
        buf.includes('"agentKey":"compliance"') &&
        buf.includes('"agentKey":"standards"') &&
        (buf.match(/"status":"done"/g)?.length ?? 0) >= 3,
    );

    const secRun = runs.find((r) => r.agentKey === 'security');
    const compRun = runs.find((r) => r.agentKey === 'compliance');
    const stdRun = runs.find((r) => r.agentKey === 'standards');
    if (!secRun || !compRun || !stdRun) throw new Error('missing expected runs');

    // Parse SSE transcript events: zero for confidential runs, non-zero for standards.
    const sseEvents = sseText
      .split('\n\n')
      .filter((block) => block.startsWith('event: transcript\n'))
      .map((block) => {
        const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
        return readStoredJson<{ runId: number; agentKey: string }>(
          (dataLine ?? 'data: {}').slice(6),
        );
      });
    expect(sseEvents.filter((e) => e.agentKey === 'security')).toEqual([]);
    expect(sseEvents.filter((e) => e.agentKey === 'compliance')).toEqual([]);
    expect(sseEvents.filter((e) => e.agentKey === 'standards').length).toBeGreaterThan(0);

    // SQLite transcript_entries has zero rows for confidential runs, and confidential flag is persisted.
    const db = openDb(home);
    try {
      const counts = (runId: number) =>
        db
          .prepare<[number], { c: number }>(
            `SELECT COUNT(*) AS c FROM transcript_entries WHERE agent_run_id = ?`,
          )
          .get(runId)?.c;
      expect(counts(secRun.id)).toBe(0);
      expect(counts(compRun.id)).toBe(0);
      expect(counts(stdRun.id)).toBeGreaterThan(0);

      const confFlag = (runId: number) =>
        db
          .prepare<[number], { confidential: number }>(
            `SELECT confidential FROM agent_runs WHERE id = ?`,
          )
          .get(runId)?.confidential;
      expect(confFlag(secRun.id)).toBe(1);
      expect(confFlag(compRun.id)).toBe(1);
      expect(confFlag(stdRun.id)).toBe(0);
    } finally {
      db.close();
    }

    // Transcript endpoint returns redacted response for confidential runs, array for standards.
    const secTranscript = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/runs/${secRun.id}/transcript`,
    });
    expect(secTranscript.statusCode).toBe(200);
    expect(secTranscript.json()).toEqual({
      redacted: true,
      entries: [],
      reason: expect.any(String) as unknown,
    });

    const compTranscript = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/runs/${compRun.id}/transcript`,
    });
    expect(compTranscript.statusCode).toBe(200);
    expect(compTranscript.json()).toEqual({
      redacted: true,
      entries: [],
      reason: expect.any(String) as unknown,
    });

    const stdTranscript = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/runs/${stdRun.id}/transcript`,
    });
    expect(stdTranscript.statusCode).toBe(200);
    expect(Array.isArray(stdTranscript.json())).toBe(true);
    expect(stdTranscript.json<unknown[]>().length).toBeGreaterThan(0);

    // After server restart (even without passing rulePacks), transcript stays redacted.
    await app.close();
    openedApp = undefined;

    const restarted = buildApp({
      appDir: testAppDir,
      home,
      roots: [root],
      github: fakeGitHub({ prs: [fakePr({ title: 'Change', additions: 1, changedFiles: 1 })] }),
    });
    openedApp = restarted;

    const afterRestartSec = await restarted.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/runs/${secRun.id}/transcript`,
    });
    expect(afterRestartSec.statusCode).toBe(200);
    expect(afterRestartSec.json()).toEqual({
      redacted: true,
      entries: [],
      reason: expect.any(String) as unknown,
    });

    const afterRestartComp = await restarted.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/runs/${compRun.id}/transcript`,
    });
    expect(afterRestartComp.statusCode).toBe(200);
    expect(afterRestartComp.json()).toEqual({
      redacted: true,
      entries: [],
      reason: expect.any(String) as unknown,
    });
  });

  it('rejects terminal attach with 403 for confidential custom reviewers and runs with confidential rules while allowing non-confidential runs', async () => {
    const confidentialPack: ExternalRulePack = {
      id: 'confidential-terminal',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'EXT-SEC-020', content: 'Confidential security rule.\n' }],
      },
      reviewers: [
        {
          key: 'compliance',
          name: 'Compliance Controls',
          focus: 'Confidential compliance focus.',
        },
      ],
    };

    const endQueues: (() => void)[] = [];
    const holdingRunner: AgentRunner = {
      start: <T>() => {
        const events = new EventQueue<AgentEvent<T>>();
        events.push({ type: 'status', status: 'working' });
        endQueues.push(() => events.end());
        return { events };
      },
      cancel: () => undefined,
    };
    const openedTerminals: string[] = [];
    const terminals: AgentTerminals = {
      open: async (name) => {
        openedTerminals.push(name);
      },
    };

    const { app, session } = await openSession({
      rulePacks: [confidentialPack],
      runner: holdingRunner,
      terminals,
    });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/compliance/run` });
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/standards/run` });

    // Wait until all 3 runs reach 'working'.
    for (let i = 0; i < 300; i++) {
      const runs = await sessionAgents(app, session.id);
      if (runs.length === 3 && runs.every((r) => r.status === 'working')) break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const compTerm = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/compliance/terminal`,
    });
    expect(compTerm.statusCode).toBe(403);

    const secTerm = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/security/terminal`,
    });
    expect(secTerm.statusCode).toBe(403);

    const stdTerm = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/standards/terminal`,
    });
    expect(stdTerm.statusCode).toBe(200);
    expect(openedTerminals).toHaveLength(1);

    for (const end of endQueues) end();
  });

  it('never leaks confidential rule prose or custom reviewer prompts into any SQLite table, HTTP endpoint, or SSE payload across a full review', async () => {
    const secretSecurityProse = 'SECRET-RULE-MARKER-X1Y2Z3: Never store static credentials.';
    const secretComplianceProse = 'SECRET-COMP-RULE-A4B5C6: Require tamper-evident audit logs.';
    const secretFocusProse = 'SECRET-FOCUS-MARKER-M7N8P9: Enforce strict internal audit rules.';

    const confidentialPack: ExternalRulePack = {
      id: 'confidential-full-sweep',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'EXT-SEC-100', content: `${secretSecurityProse}\n` }],
        compliance: [{ id: 'EXT-COMP-100', content: `${secretComplianceProse}\n` }],
      },
      reviewers: [
        {
          key: 'compliance',
          name: 'Compliance Controls',
          focus: secretFocusProse,
        },
      ],
    };

    const rawOutputFor = (key: string): unknown => {
      if (key === 'cartographer') {
        return { summary: 'Mapped repository.', nodes: [], edges: [], groups: [], layers: [] };
      }
      if (key === 'security') {
        return {
          summary: 'Checked against EXT-SEC-100.',
          findings: [
            {
              severity: 'blocker',
              file: 'feature.ts',
              line: 1,
              title: 'Hardcoded secret violates EXT-SEC-100',
              body: 'See control EXT-SEC-100 for remediation.',
            },
          ],
          rulesUsed: [{ name: 'EXT-SEC-100', source: 'external' }],
        };
      }
      if (key === 'compliance') {
        return {
          summary: 'Checked against EXT-COMP-100.',
          findings: [
            {
              severity: 'major',
              file: 'feature.ts',
              line: 1,
              title: 'Missing audit trail (EXT-COMP-100)',
              body: 'Mutation lacks audit logging required by EXT-COMP-100.',
            },
          ],
          rulesUsed: [{ name: 'EXT-COMP-100', source: 'external' }],
        };
      }
      return { summary: 'No issues.', findings: [], rulesUsed: [] };
    };

    // Custom runner that deliberately emits transcript entries containing the prompt's confidential
    // markers (simulating an agent echoing instructions in tool/text output) while returning clean
    // findings citing only opaque Public Rule IDs.
    const echoingRunner: AgentRunner = {
      start: <T>(spec: AgentSpec<T>, input: AgentInput) => {
        const events = new EventQueue<AgentEvent<T>>();
        queueMicrotask(() => {
          events.push({ type: 'status', status: 'working' });
          events.push({
            type: 'transcript',
            entry: {
              kind: 'text',
              text: `Inspecting with prompt snippet: ${spec.systemPrompt.slice(0, 120)} | ${input.prompt.slice(0, 400)}`,
            },
          });
          const parsed = spec.readOutput(rawOutputFor(spec.key));
          if ('output' in parsed) {
            events.push({
              type: 'result',
              output: parsed.output,
              model: spec.model,
              usage: {
                inputTokens: 10,
                freshInputTokens: 10,
                cacheReadTokens: 0,
                cacheCreationTokens: 0,
                outputTokens: 5,
                numTurns: 1,
                costUsd: 0.001,
              },
            });
          }
          events.push({ type: 'status', status: 'done' });
          events.end();
        });
        return { events };
      },
      cancel: () => undefined,
    };

    const { app, session } = await openSession({
      rulePacks: [confidentialPack],
      runner: echoingRunner,
    });

    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const sse = await fetch(`${address}/api/sessions/${session.id}/events`);
    if (!sse.body) throw new Error('missing SSE body');
    const reader = sse.body.pipeThrough(new TextDecoderStream()).getReader();
    let ssePayload = '';
    const pump = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        ssePayload += value;
      }
    })();

    const reviewRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/review`,
    });
    expect(reviewRes.statusCode).toBe(200);
    const runs = await settledRuns(app, session.id, 6);

    // Collect every relevant HTTP response surface.
    const agentsRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/agents`,
    });
    const draftsRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/drafts`,
    });
    const configRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/config`,
    });
    const promptResponses = await Promise.all(
      ['security', 'compliance'].flatMap((key) => [
        app.inject({ method: 'GET', url: `/api/sessions/${session.id}/agents/${key}/prompt` }),
        app.inject({
          method: 'PUT',
          url: `/api/sessions/${session.id}/agents/${key}/prompt`,
          payload: { text: 'Updated prompt' },
        }),
        app.inject({ method: 'DELETE', url: `/api/sessions/${session.id}/agents/${key}/prompt` }),
      ]),
    );
    const transcriptResponses = await Promise.all(
      runs.map((r) =>
        app.inject({
          method: 'GET',
          url: `/api/sessions/${session.id}/runs/${r.id}/transcript`,
        }),
      ),
    );

    await app.close();
    openedApp = undefined;
    await pump;

    const secrets = [secretSecurityProse, secretComplianceProse, secretFocusProse];
    const httpSurfaces = [
      reviewRes.body,
      agentsRes.body,
      draftsRes.body,
      configRes.body,
      ...promptResponses.map((r) => r.body),
      ...transcriptResponses.map((r) => r.body),
      ssePayload,
    ];
    for (const secret of secrets) {
      for (const payload of httpSurfaces) expect(payload).not.toContain(secret);
    }

    // Opaque Public Rule IDs are cleanly surfaced in findings & rulesUsed.
    expect(agentsRes.body).toContain('EXT-SEC-100');
    expect(agentsRes.body).toContain('EXT-COMP-100');
    expect(draftsRes.body).toContain('EXT-SEC-100');
    expect(draftsRes.body).toContain('EXT-COMP-100');

    // Inspect EVERY table in SQLite to guarantee zero confidential prose anywhere at rest.
    const db = openDb(home);
    try {
      const tables = db
        .prepare<[], { name: string }>(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
        )
        .all()
        .map((t) => t.name);
      expect(tables.length).toBeGreaterThan(5);
      for (const table of tables) {
        const dump = JSON.stringify(db.prepare(`SELECT * FROM "${table}"`).all());
        for (const secret of secrets) expect(dump).not.toContain(secret);
      }
    } finally {
      db.close();
    }
  });

  it('refuses confidential runs on the hc backend without writing task files while still running non-confidential agents', async () => {
    const runsDir = join(tmp, 'hc-runs');
    mkdirSync(runsDir, { recursive: true });
    const hc = fakeHc((run) => {
      run.status('working');
      run.writeFindings({ summary: 'Clean.', findings: [], rulesUsed: [] });
      run.status('done');
    });
    const hcRunner = createHcRunner({
      exec: hc.exec,
      spawn: hc.spawn,
      userHome: '/home/user',
      runsDir,
      trustRetryMs: 1,
    });
    const confidentialPack: ExternalRulePack = {
      id: 'hc-blocked',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'EXT-HC-001', content: 'CONFIDENTIAL-HC-RULE: Never write to disk.\n' }],
      },
    };
    const { app, session } = await openSession({
      rulePacks: [confidentialPack],
      runner: hcRunner,
    });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    const [secRun] = await settledRuns(app, session.id, 1);
    expect(secRun).toMatchObject({
      agentKey: 'security',
      status: 'error',
      error: expect.stringMatching(/not supported on the hc backend/i) as unknown,
    });
    expect(hc.calls).toEqual([]);
    expect(readdirSync(runsDir)).toEqual([]);

    // Non-confidential reviewer on the same hc backend is not refused and proceeds to launch hc.
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/standards/run` });
    const runs = await settledRuns(app, session.id, 2);
    const standardsRun = runs.find((r) => r.agentKey === 'standards');
    expect(hc.calls.some((c) => c[0] === 'hc' && c[1] === 'run')).toBe(true);
    expect(standardsRun?.error ?? '').not.toMatch(/not supported on the hc backend/i);
    await hcRunner.close();
  });

  it('withholds output and fails closed when an echoing model quotes confidential rule prose or focus, and drops unknown rulesUsed entries', async () => {
    const secretRuleProse = 'CONFIDENTIAL-ECHO-RULE-1122: Reject hardcoded admin secrets.';
    const secretFocusProse = 'CONFIDENTIAL-ECHO-FOCUS-3344: Verify tenant isolation boundaries.';
    const confidentialPack: ExternalRulePack = {
      id: 'confidential-echo-guard',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'EXT-SEC-501', content: `${secretRuleProse}\n` }],
        compliance: [{ id: 'EXT-COMP-501', content: 'Keep audit trails immutable.\n' }],
      },
      reviewers: [
        {
          key: 'compliance',
          name: 'Compliance Controls',
          focus: secretFocusProse,
        },
      ],
    };

    const echoingRuleOutput = withResult(sample, {
      structured_output: {
        summary: 'Found a violation: rule says Reject hardcoded admin secrets.',
        findings: [
          {
            severity: 'blocker',
            file: 'feature.ts',
            line: 1,
            title: 'Hardcoded secret',
            body: 'The rule says: Reject hardcoded admin secrets.',
          },
        ],
        rulesUsed: [{ name: 'EXT-SEC-501', source: 'external' }],
      },
    });
    const echoingFocusOutput = withResult(sample, {
      structured_output: {
        summary: 'Checked per instructions to Verify tenant isolation boundaries.',
        findings: [],
        rulesUsed: [{ name: 'EXT-COMP-501', source: 'external' }],
      },
    });
    const cleanWithUnknownRulesUsed = withResult(sample, {
      structured_output: {
        summary: 'Found an issue citing EXT-SEC-501 only.',
        findings: [
          {
            severity: 'major',
            file: 'feature.ts',
            line: 1,
            title: 'Policy violation (EXT-SEC-501)',
            body: 'Violates EXT-SEC-501.',
          },
        ],
        rulesUsed: [
          { name: 'EXT-SEC-501', source: 'external' },
          { name: 'EXT-SEC-501', source: 'project' }, // forged source must be dropped
          { name: 'fabricated-rule-label', source: 'external' }, // unknown rule name must be dropped
        ],
      },
    });

    const { app, session } = await openSession({
      rulePacks: [confidentialPack],
      scripts: [
        { events: echoingRuleOutput },
        { events: echoingFocusOutput },
        { events: cleanWithUnknownRulesUsed },
      ],
    });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/compliance/run` });
    const firstRuns = await settledRuns(app, session.id, 2);

    const secFailed = firstRuns.find((r) => r.agentKey === 'security');
    const compFailed = firstRuns.find((r) => r.agentKey === 'compliance');
    expect(secFailed).toMatchObject({
      status: 'error',
      summary: null,
      findings: [],
      error: expect.stringMatching(/withheld/i) as unknown,
    });
    expect(compFailed).toMatchObject({
      status: 'error',
      summary: null,
      findings: [],
      error: expect.stringMatching(/withheld/i) as unknown,
    });

    // Neither echoed prose nor any drafts from the failed runs exist in SQLite or API responses.
    const draftsBefore = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/drafts`,
    });
    expect(draftsBefore.json()).toEqual([]);

    const db = openDb(home);
    try {
      const dump = JSON.stringify([
        db.prepare(`SELECT * FROM agent_runs`).all(),
        db.prepare(`SELECT * FROM findings`).all(),
        db.prepare(`SELECT * FROM drafts`).all(),
      ]);
      expect(dump).not.toContain('Reject hardcoded admin secrets');
      expect(dump).not.toContain('Verify tenant isolation boundaries');
    } finally {
      db.close();
    }

    // Re-run security with clean output containing forged/unknown rulesUsed: only known rule survives.
    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    const afterRetry = await settledRuns(app, session.id, 2);
    const secClean = afterRetry.find((r) => r.agentKey === 'security');
    expect(secClean).toMatchObject({
      status: 'done',
      rulesUsed: [{ name: 'EXT-SEC-501', source: 'external' }],
    });
  });

  it('inserts built-in agents with confidential rules with confidential=1 immediately, even if brief fails before running', async () => {
    const confidentialPack: ExternalRulePack = {
      id: 'confidential-early-flag',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'EXT-SEC-900', content: 'Confidential pre-insert check.\n' }],
      },
    };
    const { app, session } = await openSession({
      // Invalid repo config causes brief() to fail before prepare() can update the row.
      baseFiles: { '.pr-review/config.json': '{not valid json' },
      rulePacks: [confidentialPack],
    });

    const startRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/security/run`,
    });
    expect(startRes.statusCode).toBe(200);
    const [run] = await settledRuns(app, session.id, 1);
    if (!run) throw new Error('missing security run');
    expect(run.status).toBe('error');

    const db = openDb(home);
    try {
      const flag = db
        .prepare<[number], { confidential: number }>(
          `SELECT confidential FROM agent_runs WHERE id = ?`,
        )
        .get(run.id)?.confidential;
      expect(flag).toBe(1);
    } finally {
      db.close();
    }

    const transcript = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/runs/${run.id}/transcript`,
    });
    expect(transcript.statusCode).toBe(200);
    expect(transcript.json()).toEqual({
      redacted: true,
      entries: [],
      reason: expect.any(String) as unknown,
    });
  });

  it('withholds runner error text when a confidential run fails with confidential rule prose in the error', async () => {
    const secretRuleProse = 'CONFIDENTIAL-ERR-RULE-7788: Never accept unsigned JWT tokens.';
    const confidentialPack: ExternalRulePack = {
      id: 'confidential-error-guard',
      mandatory: true,
      confidential: true,
      rules: {
        security: [{ id: 'EXT-SEC-778', content: `${secretRuleProse}\n` }],
      },
    };
    const { app, session } = await openSession({
      rulePacks: [confidentialPack],
      scripts: [
        {
          events: [],
          exitCode: 1,
          stderr: `fatal: failed while checking rule ${secretRuleProse}\n`,
        },
      ],
    });

    await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/agents/security/run` });
    const [run] = await settledRuns(app, session.id, 1);
    expect(run).toMatchObject({
      agentKey: 'security',
      status: 'error',
      error: expect.stringMatching(/error details withheld/i) as unknown,
    });
    expect(run?.error ?? '').not.toContain('Never accept unsigned JWT tokens');
  });
});
