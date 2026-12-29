import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addDraft } from '../../drafts/drafts';
import { type Db, openDb } from '../../infra/db';
import { makeTempHome } from '../../testing/fixtures';
import { readComments, runTokens } from './comments';
import { type AgentRun, readRun } from './storedRuns';

let db: Db;
let removeTmp: () => void;

const RULES = [
  { name: 'docs/security.md', source: 'project' },
  { name: 'secrets', source: 'default' },
];

beforeEach(() => {
  const tmp = makeTempHome();
  removeTmp = tmp.remove;
  db = openDb(tmp.home);
  db.exec(`
    INSERT INTO repos (id, path) VALUES (1, '/dev/widgets');
    INSERT INTO sessions (id, repo_id, pr_number, title, base_sha, head_sha, worktree_path, status, created_at)
      VALUES (1, 1, 7, 'Add feature', 'b', 'h', '/w', 'open', '2026-12-01');`);
});

afterEach(() => {
  db.close();
  removeTmp();
});

function storeRun(columns: Record<string, string | number | null> = {}): AgentRun {
  const all: Record<string, string | number | null> = {
    session_id: 1,
    agent_key: 'security',
    model: 'claude-haiku-5-5',
    status: 'done',
    started_at: '2026-12-01',
    provider: 'claude-code',
    raw_result: JSON.stringify({ summary: 'ok', findings: [], rulesUsed: RULES }),
    ...columns,
  };
  const names = Object.keys(all);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO agent_runs (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
    )
    .run(...Object.values(all));
  const run = readRun(db, Number(lastInsertRowid), () => 'Security');
  if (!run) throw new Error('The run just stored could not be read back');
  return run;
}

const TOKENS = {
  input_tokens: 1200,
  fresh_input_tokens: 200,
  cache_read_tokens: 900,
  cache_creation_tokens: 100,
  output_tokens: 80,
};

interface StoredComment {
  severity?: 'blocker' | 'major' | 'minor' | 'nit';
  title?: string;
  findingBody?: string;
  findingEndLine?: number | null;
  suggestedFix?: string | null;
  draftFix?: string | null;
  draftBody?: string;
  file?: string;
  line?: number;
  endLine?: number;
  duplicateOf?: number;
  ruleName?: string | null;
  ruleSource?: string | null;
}

function storeComment(run: AgentRun, c: StoredComment = {}): number {
  const file = c.file ?? 'src/api.ts';
  const line = c.line ?? 10;
  const suggestedFix = c.suggestedFix === undefined ? 'bind(params)' : c.suggestedFix;
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO findings (agent_run_id, severity, file, line, end_line, title, body, suggested_fix, rule_name, rule_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      run.id,
      c.severity ?? 'major',
      file,
      line,
      c.findingEndLine ?? null,
      c.title ?? 'SQL injection',
      c.findingBody ?? 'Bind the params.',
      suggestedFix,
      c.ruleName ?? null,
      c.ruleSource ?? null,
    );
  return addDraft(db, {
    sessionId: 1,
    origin: 'agent',
    agentRunId: run.id,
    findingId: Number(lastInsertRowid),
    state: c.duplicateOf === undefined ? 'suggested' : 'suppressed',
    duplicateOfDraftId: c.duplicateOf ?? null,
    file,
    line,
    endLine: c.endLine ?? line,
    body: c.draftBody ?? 'Bind the params.',
    suggestedFix: c.draftFix === undefined ? suggestedFix : c.draftFix,
    anchoredSha: 'h',
    onDiff: true,
  }).id;
}

describe('runTokens', () => {
  it('is unknown when the run never reported its turns, even with counts stored (a run from before #88)', () => {
    const run = storeRun({ input_tokens: 500, output_tokens: 40, num_turns: null });

    expect(runTokens(run)).toBe('unknown');
  });

  it("copies the run's five token counts once it has made calls", () => {
    const run = storeRun({ ...TOKENS, num_turns: 2 });

    expect(runTokens(run)).toEqual({
      input: 1200,
      freshInput: 200,
      cacheRead: 900,
      cacheCreation: 100,
      output: 80,
    });
  });
});

describe('readComments', () => {
  it('gives one comment per draft id, in the order asked, with what the draft shows and what produced it', () => {
    const run = storeRun({ ...TOKENS, num_turns: 3 });
    const first = storeComment(run, {
      severity: 'blocker',
      title: 'Token in logs',
      findingBody: 'Raw finding text.',
      draftBody: 'What the reviewer sees.',
      file: 'src/log.ts',
      line: 4,
      findingEndLine: null,
      endLine: 6,
      suggestedFix: 'redact(token)',
    });
    const second = storeComment(run, { file: 'src/api.ts', line: 20 });

    const comments = readComments(db, run, [second, first]);

    const source = {
      provider: 'claude-code',
      model: 'claude-haiku-5-5',
      rules: RULES,
      runTokens: { input: 1200, freshInput: 200, cacheRead: 900, cacheCreation: 100, output: 80 },
    };
    expect(comments).toEqual([
      {
        id: second,
        runId: run.id,
        agent: { key: 'security', name: 'Security' },
        file: 'src/api.ts',
        line: 20,
        endLine: 20,
        severity: 'major',
        title: 'SQL injection',
        body: 'Bind the params.',
        suggestedFix: 'bind(params)',
        duplicate: false,
        source,
      },
      {
        id: first,
        runId: run.id,
        agent: { key: 'security', name: 'Security' },
        file: 'src/log.ts',
        line: 4,
        endLine: 6,
        severity: 'blocker',
        title: 'Token in logs',
        body: 'What the reviewer sees.',
        suggestedFix: 'redact(token)',
        duplicate: false,
        source,
      },
    ]);
  });

  it('marks a draft held as a duplicate', () => {
    const run = storeRun();
    const original = storeComment(run);
    const id = storeComment(run, { duplicateOf: original });

    expect(readComments(db, run, [id]).map((c) => c.duplicate)).toEqual([true]);
  });

  it('takes the suggested fix from the finding, not the draft', () => {
    const run = storeRun();
    const id = storeComment(run, { suggestedFix: 'bind(params)', draftFix: 'escape(input)' });

    expect(readComments(db, run, [id]).map((c) => c.suggestedFix)).toEqual(['bind(params)']);
  });

  it('names the provider unknown when the run has none', () => {
    const run = storeRun({ provider: null });
    const id = storeComment(run);

    expect(readComments(db, run, [id]).map((c) => c.source.provider)).toEqual(['unknown']);
  });

  it('names the rule stored on its finding', () => {
    const run = storeRun();
    const id = storeComment(run, { ruleName: 'docs/security.md', ruleSource: 'project' });

    expect(readComments(db, run, [id])[0]).toHaveProperty('rule', {
      name: 'docs/security.md',
      source: 'project',
    });
  });

  it('leaves rule out for a finding stored without one, as every finding from before it was', () => {
    const run = storeRun();
    const id = storeComment(run, { ruleName: null, ruleSource: null });

    expect(readComments(db, run, [id])[0]).not.toHaveProperty('rule');
  });

  it("gives each comment in one call its own finding's rule", () => {
    const run = storeRun();
    const withRule = storeComment(run, { ruleName: 'secrets', ruleSource: 'default' });
    const withoutRule = storeComment(run, { line: 30 });

    const [first, second] = readComments(db, run, [withRule, withoutRule]);

    expect(first).toHaveProperty('rule', { name: 'secrets', source: 'default' });
    expect(second).not.toHaveProperty('rule');
  });

  it("keeps the rule off the run's stored findings", () => {
    const run = storeRun();
    storeComment(run, { ruleName: 'docs/security.md', ruleSource: 'project' });

    const stored = readRun(db, run.id, () => 'Security');

    expect(stored?.findings).toHaveLength(1);
    expect(stored?.findings[0]).not.toHaveProperty('rule');
  });
});
