import { readFix } from '../../shared/fix';
import type { Session } from '../sessions/session';
import { type Draft, isPostable, span } from './drafts';
import { codeBlock } from './posting';

function fixText(suggestedFix: string | null): string {
  const fix = readFix(suggestedFix);
  switch (fix.kind) {
    case 'none': {
      return '';
    }
    case 'text': {
      return `\n\nSuggested fix:\n\n${fix.text}`;
    }
    case 'code': {
      return `\n\nSuggested fix:\n\n${codeBlock(fix.code)}`;
    }
  }
}

export function exportMarkdown(
  session: Session,
  drafts: Draft[],
): { markdown: string; comments: number } {
  const kept = drafts.filter(isPostable);
  const comments = kept.map((d) => {
    const where = span(d.file, d.line, d.endLine);
    return `### \`${where}\`\n\n${d.body}${fixText(d.suggestedFix)}\n`;
  });
  const markdown = `# Review: ${session.title}

Base: \`${session.baseRef}\` (${session.baseSha.slice(0, 7)}), snapshot ${session.headSha.slice(0, 7)}

## Summary



## Comments

${comments.join('\n') || '(none)\n'}`;
  return { markdown, comments: kept.length };
}
