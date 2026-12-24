export const hasFix = (fix: string | null): fix is string => fix !== null && fix.trim() !== '';

export type ReadFix = { kind: 'code'; code: string } | { kind: 'text'; text: string };

const FENCE_LINE = /^ {0,3}(?:```|~~~)/m;
const PROSE_START = /^[A-Z][a-z]*[ ,]/;

const onlyFencedCode = (fix: string): string | null => {
  const trimmed = fix.trim();
  const fence = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
  const rest = trimmed.split('\n').slice(1);
  const last = rest.pop();
  if (fence === undefined || last === undefined) return null;
  const closes = (line: string): boolean => {
    const mark = line.trimEnd();
    return mark.startsWith(fence) && mark.replaceAll(fence.charAt(0), '') === '';
  };
  if (!closes(last) || rest.some(closes)) return null;
  return rest.join('\n');
};

export const readFix = (fix: string): ReadFix => {
  const code = onlyFencedCode(fix);
  if (code !== null) return { kind: 'code', code };
  if (FENCE_LINE.test(fix) || PROSE_START.test(fix)) return { kind: 'text', text: fix };
  return { kind: 'code', code: fix };
};
