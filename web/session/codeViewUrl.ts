import { useEffect, useRef } from 'react';

import type { ChangedFile } from '../api';
import type { ReviewFocus } from '../sessionState/reviewFocus';
import type { CodeAt } from '../ui/route';

const key = (at: CodeAt | null) => (at ? `${at.line}:${at.file}` : '');

// Where the full-screen code view is: its file, at the line it was last taken to in that file.
function shownAt({ full, code, reveal }: ReviewFocus): CodeAt | null {
  if (!full || !code) return null;
  return { file: code.active, line: reveal?.file === code.active ? reveal.line : 1 };
}

// Keeps the full-screen code view and the URL in step (#73). A URL that moved (a reload, Back,
// Forward) opens the code view at its file and line, or leaves it. A code view that moved writes
// the URL: entering or leaving it is a new history entry, moving within it replaces the current one.
// It waits for the changed files, so a changed file opens as a diff.
export function useCodeViewUrl(
  focus: ReviewFocus,
  files: ChangedFile[] | null,
  codeAt: CodeAt | null,
  onCodeAt: (at: CodeAt | null, replace: boolean) => void,
): void {
  const shown = shownAt(focus);
  const urlKey = key(codeAt);
  const shownKey = key(shown);
  // Where the URL and the code view were last in step, and the URL as last seen.
  const synced = useRef('');
  const seenUrl = useRef('');
  useEffect(() => {
    if (files === null) return;
    if (urlKey !== seenUrl.current) {
      seenUrl.current = urlKey;
      if (urlKey === synced.current) return; // the URL caught up with the code view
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
