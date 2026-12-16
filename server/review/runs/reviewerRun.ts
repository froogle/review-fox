import { addDraft, isOnDiff } from '../../drafts/drafts';
import { type ChangedFile, listChangedFiles } from '../../git/diff';
import type { Db } from '../../infra/db';
import { sessionRange } from '../../sessions/session';
import { type DuplicateLink, matchDuplicates } from '../matching';
import { findingLines, heldByPlace } from '../placeRule';
import type { ReviewerBrief } from '../plan';
import type { Finding } from '../reviewers';
import type { RunDriver } from './runDriver';

// A reviewer's run: one agent, then the place rule and the matching agent (#22, #72), then its
// findings stored and turned into suggested drafts, or suppressed ones where they repeat a prior
// issue.
export async function runReviewer(run: RunDriver, brief: ReviewerBrief): Promise<void> {
  const r = run.orFail(await run.runAgent(brief.spec, brief.prompt, { diff: brief.diff }));
  if (!r) return;
  const { findings, summary } = r.output;
  const { db, exec } = run.deps;
  let changed: ChangedFile[];
  let held: Map<number, DuplicateLink>;
  // A git failure here (the repo gone, or the server stopping mid-save) must end the run, not
  // escape the detached drive as an unhandled rejection.
  try {
    // Same range as the diff view: the main repo holds the fetched objects.
    const range = sessionRange(exec, run.session);
    changed = await listChangedFiles(range);
    held = await heldByPlace(range, brief.spec.key, brief.prior.drafts, findings);
  } catch (e) {
    run.failSave(e);
    return;
  }
  // The matching agent sees only the findings the place rule didn't hold back.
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
  // Each finding becomes a suggested draft (spec §6.4, §9).
  run.finishWith(
    r,
    () => {
      dropUntouchedSuggestions(db, run.id, brief.later);
      for (const [i, f] of findings.entries()) addFinding(run, f, changed, held.get(i));
      return summary;
    },
    matched.note,
  );
}

// One finding and the draft it becomes, on the head, on the diff if its lines are: suggested, or
// suppressed when it repeats `duplicate`.
function addFinding(
  run: RunDriver,
  f: Finding,
  changed: ChangedFile[],
  duplicate: DuplicateLink | undefined,
) {
  const { id, session } = run;
  const { db } = run.deps;
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO findings (agent_run_id, severity, file, line, end_line, title, body, suggested_fix)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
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
    );
  const { line, endLine } = findingLines(f);
  const hunks = changed.find((c) => c.path === f.file)?.hunks ?? [];
  addDraft(db, {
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
    body: suggestionBody(f),
    suggestedFix: f.suggestedFix ?? null,
    anchoredSha: session.headSha,
    onDiff: isOnDiff(hunks, line, endLine),
  });
}

const suggestionBody = (f: { title: string; body: string }): string =>
  `**${f.title}**\n\n${f.body}`;

// Spec §6.9: a new result replaces the agent's earlier suggestions in this session, except
// ones the user acted on: accepted, discarded, edited (body no longer the generated one), or
// restored from suppressed (still linked, #22). Its earlier suppressed drafts are replaced too.
// A later review (#79) replaces only those from runs at its own head: it reviewed only the new
// commits, so what earlier heads' runs found still stands.
function dropUntouchedSuggestions(db: Db, runId: number, later: boolean) {
  const rows = db
    .prepare<[number, number], { id: number; body: string; title: string; findingBody: string }>(
      `SELECT d.id, d.body, f.title, f.body AS findingBody
       FROM drafts d JOIN findings f ON f.id = d.finding_id JOIN agent_runs r ON r.id = d.agent_run_id
       JOIN agent_runs cur ON cur.id = ? AND cur.session_id = r.session_id AND cur.agent_key = r.agent_key
       WHERE r.id <> cur.id AND (? = 0 OR r.head_sha IS cur.head_sha) AND (d.state = 'suppressed' OR (d.state = 'suggested'
         AND d.duplicate_of_draft_id IS NULL AND d.duplicate_of_thread_id IS NULL))`,
    )
    .all(runId, later ? 1 : 0);
  const del = db.prepare(`DELETE FROM drafts WHERE id = ?`);
  for (const r of rows)
    if (r.body === suggestionBody({ title: r.title, body: r.findingBody })) del.run(r.id);
}
