import { type JSX, useMemo } from 'react';

import type { ChangedFile, Draft, LineRange, ReviewThread } from '../api';
import { type DraftsApi, where } from '../sessionState/draftQueue';
import { type CodeTab, useReviewFocus } from '../sessionState/reviewFocus';
import { CodeFileView, type DraftAt } from './CodeFileView';
import { useThreadDisplay } from './threadDisplay';

// An expanded draft's code (#80): its file in the same editor as the code view, at the draft's
// lines, sized to the changes around them and scrollable to the rest. Only one editor is mounted
// at a time (editor models are named by file), so it gives way while other code is open.
export function DraftCode({
  draft: d,
  sessionId,
  files,
  threads,
  drafts,
}: {
  draft: Draft;
  sessionId: number;
  files: ChangedFile[];
  threads: ReviewThread[];
  drafts: DraftsApi;
}): JSX.Element {
  const focus = useReviewFocus();
  const display = useThreadDisplay();
  const diff = files.find((f) => f.path === d.file);
  const { line, endLine } = d;
  const fit = useMemo(() => fitTo({ line, endLine }, diff?.hunks ?? []), [line, endLine, diff]);
  const at = useMemo<DraftAt>(
    () => ({ lines: { line, endLine }, reveal: { file: d.file, line: fit.line } }),
    [d.file, line, endLine, fit.line],
  );
  const tab = useMemo<CodeTab>(() => ({ path: d.file, ...(diff && { diff }) }), [d.file, diff]);
  const body = () => {
    if (d.stale)
      return <p className="code-pane-message">{where(d.file, d)} is no longer in the file.</p>;
    if (focus.code) return null; // the code view, or code beside the map, has the editor
    return (
      <CodeFileView
        key={d.file}
        sessionId={sessionId}
        tab={tab}
        threads={threads}
        display={display}
        drafts={drafts}
        at={at}
      />
    );
  };
  return (
    <section
      aria-label="Code under the draft"
      className="draft-expanded draft-code"
      style={{ ['--code-rows' as string]: fit.rows }}
    >
      <div className="draft-code-bar">
        <button
          className="btn-subtle"
          onClick={() => focus.openInCodeView(d.file, d.line, { draftId: d.id })}
        >
          Open full file
        </button>
      </div>
      {body()}
    </section>
  );
}

const MIN_ROWS = 8;
const MAX_ROWS = 30;
const NEAR = 3; // a hunk this close to the draft's lines counts as around them

// The line to centre on and the rows to show: the draft's lines and the hunks touching them, with
// a line of room above and below, so the changes around the draft show without scrolling.
export function fitTo(
  { line, endLine }: LineRange,
  hunks: ChangedFile['hunks'],
): { line: number; rows: number } {
  let first = line;
  let last = endLine;
  let removed = 0; // lines the inline diff shows between them, at most
  for (const h of hunks) {
    const end = h.newStart + Math.max(h.newLines, 1) - 1;
    if (end < line - NEAR || h.newStart > endLine + NEAR) continue;
    first = Math.min(first, h.newStart);
    last = Math.max(last, end);
    removed += h.oldLines;
  }
  const rows = last - first + 1 + removed + 2;
  if (rows > MAX_ROWS) return { line: Math.round((line + endLine) / 2), rows: MAX_ROWS };
  return { line: Math.round((first + last) / 2), rows: Math.max(rows, MIN_ROWS) };
}
