import { useEffect, useRef } from 'react';

import type { ChangedFile } from '../api';
import { firstChangedLine, type ReviewFocus } from '../sessionState/reviewFocus';
import type { CodeAt } from '../ui/route';

const key = (at: CodeAt | null) => (at ? `${at.line}:${at.file}` : '');

function shownAt({ full, code, reveal }: ReviewFocus): CodeAt | null {
  if (!full || !code) return null;
  if (reveal?.file === code.active) return { file: code.active, line: reveal.line };
  const diff = code.tabs.find((t) => t.path === code.active)?.diff;
  return { file: code.active, line: diff ? firstChangedLine(diff) : 1 };
}

export function useCodeViewUrl(
  focus: ReviewFocus,
  files: ChangedFile[] | null,
  codeAt: CodeAt | null,
  onCodeAt: (at: CodeAt | null, replace: boolean) => void,
): void {
  const shown = shownAt(focus);
  const urlKey = key(codeAt);
  const shownKey = key(shown);
  const synced = useRef('');
  const seenUrl = useRef('');
  useEffect(() => {
    if (files === null) return;
    if (urlKey !== seenUrl.current) {
      seenUrl.current = urlKey;
      if (urlKey === synced.current) return;
      synced.current = urlKey;
      if (urlKey === shownKey) return;
      if (codeAt) focus.openInCodeView(codeAt.file, codeAt.line);
      else if (focus.full) focus.toggleFull();
      return;
    }
    if (shownKey === synced.current) return;
    const replace = synced.current !== '' && shownKey !== '';
    synced.current = shownKey;
    onCodeAt(shown, replace);
  }, [files, urlKey, shownKey, codeAt, shown, focus, onCodeAt]);
}
