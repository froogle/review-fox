import { type JSX, useMemo } from 'react';

import type { ChangedFile, Draft, LineRange, ReviewThread } from '../api';
import { type DraftsApi, where } from '../sessionState/draftQueue';
import { type CodeTab, useReviewFocus } from '../sessionState/reviewFocus';
import { CodeFileView, type DraftAt } from './CodeFileView';
import { useThreadDisplay } from './threadDisplay';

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
  const at = useMemo<DraftAt>(
    () => ({ lines: { line, endLine }, fit: withContext({ line, endLine }) }),
    [line, endLine],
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
      style={{ ['--code-rows' as string]: rowsFor(at.fit) }}
    >
      {body()}
    </section>
  );
}

const CONTEXT = 3;

const withContext = ({ line, endLine }: LineRange): LineRange => ({
  line: Math.max(1, line - CONTEXT),
  endLine: endLine + CONTEXT,
});

const rowsFor = ({ line, endLine }: LineRange): number => endLine - line + 1;
