import type { Draft } from '../drafts/drafts';
import type { Exec } from '../infra/exec';
import { relocator } from '../sessions/rebase';
import type { DuplicateLink } from './matching';
import type { Finding } from './reviewers';

const anchorGone = (): null => null;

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
    const at = await place(d).catch(anchorGone);
    if (!at) continue;
    for (const [i, f] of findings.entries()) {
      const { line, endLine } = findingLines(f);
      if (!held.has(i) && f.file === at.file && line <= at.endLine && at.line <= endLine)
        held.set(i, { draftId: d.id });
    }
  }
  return held;
}

export function findingLines(f: Finding): { line: number; endLine: number } {
  const line = Math.max(1, f.line);
  return { line, endLine: Math.max(f.endLine ?? line, line) };
}
