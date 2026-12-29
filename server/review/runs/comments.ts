import type { Severity } from '../../../shared/nodeFindings';
import { type Draft, getDraft } from '../../drafts/drafts';
import type { Db } from '../../infra/db';
import type { RuleUsed } from '../reviewers';
import type { AgentRun, StoredFinding } from './storedRuns';

export interface TokenCounts {
  input: number;
  freshInput: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
}

export interface ResultSource {
  provider: string;
  model: string | null;
  rules: AgentRun['rulesUsed'];
  runTokens: TokenCounts | 'unknown';
}

export interface ReviewComment {
  id: number;
  runId: number;
  agent: { key: string; name: string };
  file: string;
  line: number;
  endLine: number | null;
  severity: Severity;
  title: string;
  body: string;
  suggestedFix: string | null;
  duplicate: boolean;
  source: ResultSource;
  rule?: RuleUsed;
}

type FindingFields = Pick<StoredFinding, 'severity' | 'title' | 'suggestedFix'> & {
  ruleName: string | null;
  ruleSource: RuleUsed['source'] | null;
};

export function runTokens(run: AgentRun): TokenCounts | 'unknown' {
  if (run.numTurns === null || run.numTurns === 0) return 'unknown';
  return {
    input: run.inputTokens,
    freshInput: run.freshInputTokens ?? 0,
    cacheRead: run.cacheReadTokens ?? 0,
    cacheCreation: run.cacheCreationTokens ?? 0,
    output: run.outputTokens,
  };
}

export function readComments(db: Db, run: AgentRun, draftIds: number[]): ReviewComment[] {
  const source: ResultSource = {
    provider: run.provider ?? 'unknown',
    model: run.model || null,
    rules: run.rulesUsed,
    runTokens: runTokens(run),
  };
  return draftIds.map((id) => {
    const draft = storedDraft(db, run, id);
    return toComment(draft, storedFinding(db, draft), run, source);
  });
}

function storedDraft(db: Db, run: AgentRun, id: number): Draft {
  const draft = getDraft(db, run.sessionId, id);
  if (!draft) throw new Error(`Draft ${id} is not in session ${run.sessionId}`);
  return draft;
}

function storedFinding(db: Db, draft: Draft): FindingFields {
  const finding = db
    .prepare<[number], FindingFields>(
      `SELECT severity, title, suggested_fix AS suggestedFix, rule_name AS ruleName, rule_source AS ruleSource
       FROM findings WHERE id = ?`,
    )
    .get(draft.findingId ?? -1);
  if (!finding) throw new Error(`Draft ${draft.id} has no stored finding`);
  return finding;
}

function toComment(
  draft: Draft,
  finding: FindingFields,
  run: AgentRun,
  source: ResultSource,
): ReviewComment {
  const { ruleName, ruleSource } = finding;
  return {
    id: draft.id,
    runId: run.id,
    agent: { key: run.agentKey, name: run.name },
    file: draft.file,
    line: draft.line,
    endLine: draft.endLine,
    severity: finding.severity,
    title: finding.title,
    body: draft.body,
    suggestedFix: finding.suggestedFix,
    duplicate: draft.state === 'suppressed',
    source,
    ...(ruleName !== null &&
      ruleSource !== null && { rule: { name: ruleName, source: ruleSource } }),
  };
}
