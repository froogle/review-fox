import { hasFix } from '../../shared/fix';
import type { Session } from '../sessions/session';
import { type Draft, isPostable, span } from './drafts';
import { codeBlock } from './posting';

export function exportMarkdown(
  session: Session,
  drafts: Draft[],
): { markdown: string; comments: number } {
  const kept = drafts.filter(isPostable);
  const comments = kept.map((d) => {
    const where = span(d.file, d.line, d.endLine);
    const fix = hasFix(d.suggestedFix) ? `\n\nSuggested fix:\n\n${codeBlock(d.suggestedFix)}` : '';
    return `### \`${where}\`\n\n${d.body}${fix}\n`;
  });
  const markdown = `# Review: ${session.title}

Base: \`${session.baseRef}\` (${session.baseSha.slice(0, 7)}), snapshot ${session.headSha.slice(0, 7)}

## Summary



## Comments

${comments.join('\n') || '(none)\n'}`;
  return { markdown, comments: kept.length };
}
