import type { Draft } from '../drafts/drafts';
import type { Exec } from '../infra/exec';
import { relocator } from '../sessions/rebase';
import type { DuplicateLink } from './matching';
import type { Finding } from './reviewers';

// The place rule (#72): a finding from the same reviewer, on the same file, on lines that overlap
// an agent draft discarded on this PR, is held back without asking the matching agent. Each
// discarded draft's lines are first moved to the run's head, as a rebase moves them; one whose
// lines are gone there, or whose own commit is no longer in the repo, holds nothing back.
// Returns the held findings by index.
export async function heldByPlace(
  { exec, cwd, headSha }: { exec: Exec; cwd: string; headSha: string },
  agentKey: string,
  prior: Draft[],
  findings: Finding[],
): Promise<Map<number, DuplicateLink>> {
  const held = new Map<number, DuplicateLink>();
  const discarded = prior.filter(
    (d) => d.state === 'discarded' && d.origin === 'agent' && d.agentKey === agentKey,
  );
  if (discarded.length === 0 || findings.length === 0) return held;
  const { place } = relocator(exec, cwd, headSha);
  for (const d of discarded) {
    const at = await place(d).catch(() => null); // its anchoredSha gone (force-push, then gc)
    if (!at) continue;
    for (const [i, f] of findings.entries()) {
      const { line, endLine } = findingLines(f);
      if (!held.has(i) && f.file === at.file && line <= at.endLine && at.line <= endLine)
        held.set(i, { draftId: d.id });
    }
  }
  return held;
}

// A finding's lines as its draft stores them: drafts need 1 <= line <= endLine, which the
// reviewer's output schema doesn't promise.
export function findingLines(f: Finding): { line: number; endLine: number } {
  const line = Math.max(1, f.line);
  return { line, endLine: Math.max(f.endLine ?? line, line) };
}
