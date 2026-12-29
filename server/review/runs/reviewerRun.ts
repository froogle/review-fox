import { addDraft, deleteDraft, findingDraftBody, getDraft, isOnDiff } from '../../drafts/drafts';
import { type ChangedFile, listChangedFiles } from '../../git/diff';
import type { Db } from '../../infra/db';
import { sessionRange } from '../../sessions/session';
import { type DuplicateLink, matchDuplicates } from '../matching';
import { findingLines, heldByPlace } from '../placeRule';
import type { ReviewerBrief } from '../plan';
import type { Finding, RuleUsed } from '../reviewers';
import type { ReviewerRules } from '../rules';
import { readComments } from './comments';
import type { RunDriver } from './runDriver';
import { readRun } from './storedRuns';

export async function runReviewer(run: RunDriver, brief: ReviewerBrief): Promise<void> {
  const r = run.orFail(await run.runAgent(brief.spec, brief.prompt, { diff: brief.diff }));
  if (!r) return;
  const { findings, summary } = r.output;
  const { db, exec } = run.deps;
  let changed: ChangedFile[];
  let held: Map<number, DuplicateLink>;
  try {
    const range = sessionRange(exec, run.session);
    changed = await listChangedFiles(range);
    held = await heldByPlace(range, brief.spec.key, brief.prior.drafts, findings);
  } catch (e) {
    run.failSave(e);
    return;
  }
  const rest = [...findings.entries()].filter(([i]) => !held.has(i));
  const matched = await matchDuplicates(
    run,
    brief.prior,
    rest.map(([, f]) => f),
    r.usage,
  );
  if (!matched || run.isOver()) return;
  for (const [j, link] of matched.links) {
    const i = rest[j]?.[0];
    if (i !== undefined) held.set(i, link);
  }
  const draftIds: number[] = [];
  run.finishWith(
    r,
    () => {
      dropUntouchedSuggestions(db, run.id, brief.later);
      for (const [i, f] of findings.entries())
        draftIds.push(addFinding(run, f, brief.rules, changed, held.get(i)));
      return summary;
    },
    matched.note,
    () => emitComments(run, draftIds),
  );
}

function emitComments(run: RunDriver, draftIds: number[]) {
  const { db, names } = run.deps;
  const saved = readRun(db, run.id, names);
  if (!saved) throw new Error(`Run ${run.id} was not found after its save`);
  for (const c of readComments(db, saved, draftIds)) run.emit({ event: 'comment', data: c });
}

function addFinding(
  run: RunDriver,
  f: Finding,
  rules: ReviewerRules,
  changed: ChangedFile[],
  duplicate: DuplicateLink | undefined,
): number {
  const { id, session } = run;
  const { db } = run.deps;
  const rule = givenRule(rules, f.rule);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO findings (agent_run_id, severity, file, line, end_line, title, body, suggested_fix, rule_name, rule_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      f.severity,
      f.file,
      f.line,
      f.endLine ?? null,
      f.title,
      f.body,
      f.suggestedFix ?? null,
      rule?.name ?? null,
      rule?.source ?? null,
    );
  const { line, endLine } = findingLines(f);
  const hunks = changed.find((c) => c.path === f.file)?.hunks ?? [];
  return addDraft(db, {
    sessionId: session.id,
    origin: 'agent',
    agentRunId: id,
    findingId: Number(lastInsertRowid),
    state: duplicate ? 'suppressed' : 'suggested',
    duplicateOfDraftId: duplicate && 'draftId' in duplicate ? duplicate.draftId : null,
    duplicateOfThreadId: duplicate && 'threadId' in duplicate ? duplicate.threadId : null,
    file: f.file,
    line,
    endLine,
    body: findingDraftBody(f),
    suggestedFix: f.suggestedFix ?? null,
    anchoredSha: session.headSha,
    onDiff: isOnDiff(hunks, line, endLine),
  }).id;
}

function givenRule(rules: ReviewerRules, cited: RuleUsed | undefined): RuleUsed | null {
  if (!cited) return null;
  return rules.rules.some((r) => r.name === cited.name && r.source === cited.source) ? cited : null;
}

function dropUntouchedSuggestions(db: Db, runId: number, later: boolean) {
  const rows = db
    .prepare<[number, number], { id: number; sessionId: number }>(
      `SELECT d.id, d.session_id AS sessionId
       FROM drafts d JOIN agent_runs r ON r.id = d.agent_run_id
       JOIN agent_runs cur ON cur.id = ? AND cur.session_id = r.session_id AND cur.agent_key = r.agent_key
       WHERE r.id <> cur.id AND (? = 0 OR r.head_sha IS cur.head_sha) AND d.finding_id IS NOT NULL
         AND (d.state = 'suppressed' OR (d.state = 'suggested'
         AND d.duplicate_of_draft_id IS NULL AND d.duplicate_of_thread_id IS NULL))
         AND NOT EXISTS (SELECT 1 FROM draft_chats c WHERE c.draft_id = d.id)`,
    )
    .all(runId, later ? 1 : 0);
  for (const r of rows)
    if (getDraft(db, r.sessionId, r.id)?.yours === false) deleteDraft(db, r.sessionId, r.id);
}
