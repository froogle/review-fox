import { type JSX, lazy, Suspense, useEffect, useMemo, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import {
  ApiError,
  type FileDiff,
  getJson,
  type HeadFile,
  type LineRange,
  type ReviewThread,
} from '../api';
import { type DraftsApi, where } from '../sessionState/draftQueue';
import { type CodeTab, useReviewFocus } from '../sessionState/reviewFocus';
import { useSessionWords } from '../sessionState/sessionWords';
import { Spinner } from '../ui/Spinner';
import { CommentForm } from './CommentForm';
import type { EditorProps } from './DiffEditor';
import { DisplayedThread } from './DisplayedThread';
import { DraftMargin, type EditorGeometry } from './DraftMargin';
import { type ThreadDisplay, visibleThreads } from './threadDisplay';

// Monaco is large: load it only once a file is opened.
const DiffEditor = lazy(() => import('./DiffEditor').then((m) => ({ default: m.DiffEditor })));
const CodeEditor = lazy(() => import('./DiffEditor').then((m) => ({ default: m.CodeEditor })));

function Loading({ what }: { what: string }) {
  return (
    <p role="status" className="code-pane-message">
      <Spinner /> Loading {what}
    </p>
  );
}

// The text of a diff (base and head) or of a read-only file (head only).
interface FileText {
  base: string;
  head: string;
  binary: boolean;
}

function fetchText(sessionId: number, path: string, diff: boolean): Promise<FileText> {
  const q = `?path=${encodeURIComponent(path)}`;
  return diff
    ? getJson<FileDiff>(`/api/sessions/${sessionId}/diff${q}`).then((d) => ({
        base: d.base ?? '',
        head: d.head ?? '',
        binary: d.binary,
      }))
    : getJson<HeadFile>(`/api/sessions/${sessionId}/file${q}`).then((f) => ({
        base: '',
        head: f.content ?? '',
        binary: f.binary,
      }));
}

// The lines of an expanded draft (#80): taken to, instead of the review focus's reveal, and
// checked to still be in the file.
export interface DraftAt {
  lines: LineRange;
  fit: LineRange;
}

type Loaded = FileText | { error: string; missing: boolean };

// One open file: a changed file as a diff, any other read-only (comments on it are off-diff
// drafts, spec §9). Owns loading it, the selected lines and their comment form, and in the
// code view the draft margin beside its editor.
export function CodeFileView({
  sessionId,
  tab,
  threads,
  display,
  drafts,
  at,
}: {
  sessionId: number;
  tab: CodeTab;
  threads: ReviewThread[];
  display: ThreadDisplay;
  drafts: DraftsApi;
  at?: DraftAt;
}): JSX.Element {
  const { path, diff } = tab;
  const focus = useReviewFocus();
  const [text, setText] = useState<Loaded | null>(null);
  const [range, setRange] = useState<LineRange | null>(null);
  const [geometry, setGeometry] = useState<EditorGeometry | null>(null);
  const [fitHeight, setFitHeight] = useState<number | null>(null);

  useEffect(() => {
    setText(null);
    setRange(null);
    if (diff?.binary) return;
    let current = true;
    fetchText(sessionId, path, !!diff).then(
      (t) => current && setText(t),
      (e: unknown) =>
        current &&
        setText({ error: errorMessage(e), missing: e instanceof ApiError && e.status === 404 }),
    );
    return () => {
      current = false;
    };
  }, [sessionId, path, diff]);

  const fileDrafts = useMemo(
    () => drafts.drafts.filter((d) => d.file === path),
    [drafts.drafts, path],
  );
  const [inline, outdated] = useFileThreads(threads, display, path, diff);

  if (diff?.binary || (text && 'binary' in text && text.binary))
    return <p className="code-pane-message">Binary file not shown.</p>;
  const gone = at && text ? goneFrom(text, path, at.lines) : null;
  if (gone !== null)
    return (
      <p role="status" className="code-pane-message">
        {gone}
      </p>
    );
  const editor: EditorProps = {
    path,
    drafts: fileDrafts,
    onSelectLines: setRange,
    reveal: at || focus.reveal?.file !== path ? null : focus.reveal,
    fit: at?.fit ?? null,
    onFitHeight: setFitHeight,
    currentDraftId: focus.current,
    onSelectDraft: (id) => focus.select({ draftId: id }),
    onGeometry: setGeometry,
    sessionId,
  };
  return (
    <section aria-label={diff ? `Diff of ${path}` : `Read-only ${path}`} className="code-file">
      <FileNote diff={diff} />
      <div className="code-editor-row">
        <div className="code-editor" style={fitHeight === null ? {} : { height: fitHeight }}>
          <FileEditor text={text} diff={diff} editor={editor} threads={inline} display={display} />
        </div>
        {focus.full && (
          <DraftMargin
            geometry={geometry}
            drafts={fileDrafts}
            api={drafts}
            current={focus.current}
            onSelect={(d) => focus.jumpTo(d.file, d.line, { draftId: d.id })}
          />
        )}
      </div>
      <div className="code-below">
        {range && (
          <CommentForm
            file={path}
            range={range}
            onSubmit={async (body) => {
              await drafts.add(path, range, body);
              setRange(null);
            }}
          />
        )}
        <OutdatedThreads threads={outdated} display={display} />
      </div>
    </section>
  );
}

// What says a draft's file, or its lines, are no longer there; null when they are. Lines that only
// run past the end (reviewers sometimes overshoot) still show what exists.
function goneFrom(text: Loaded, path: string, lines: LineRange): string | null {
  if ('error' in text) return text.missing ? `${path} no longer exists.` : null;
  return text.head.split('\n').length < lines.line
    ? `${where(path, lines)} is no longer in the file.`
    : null;
}

// Above the editor: a rename without changes says so; a file the PR didn't change is read-only.
function FileNote({ diff }: { diff: CodeTab['diff'] }) {
  const words = useSessionWords();
  return diff ? (
    diff.status === 'renamed' && diff.additions + diff.deletions === 0 && (
      <p className="code-pane-message">Renamed from {diff.oldPath} without changes.</p>
    )
  ) : (
    <p className="code-pane-note faint">
      {words.unchanged}. Comments here go in the review summary as off-diff.
    </p>
  );
}

// The file's editor: a diff or read-only, once its text has loaded.
function FileEditor({
  text,
  diff,
  editor,
  threads,
  display,
}: {
  text: Loaded | null;
  diff: CodeTab['diff'];
  editor: EditorProps;
  threads: ReviewThread[]; // shown inline, under their lines
  display: ThreadDisplay;
}) {
  const { path } = editor;
  if (text === null) return <Loading what={diff ? 'diff' : path} />;
  if ('error' in text) {
    return (
      <p role="alert" className="code-pane-message">
        {diff ? 'Could not load the diff' : `Could not open ${path}`}: {text.error}
      </p>
    );
  }
  return (
    <Suspense fallback={<Loading what="editor" />}>
      {diff ? (
        <DiffEditor
          {...editor}
          original={text.base}
          modified={text.head}
          threads={threads}
          threadDisplay={display}
        />
      ) : (
        <CodeEditor {...editor} content={text.head} />
      )}
    </Suspense>
  );
}

// The file's GitHub review threads that show: inline ones and outdated ones. Only a diff has
// them. Stable per file (and across expand/collapse) so the editor doesn't rebuild its thread
// zones on every render.
function useFileThreads(
  threads: ReviewThread[],
  display: ThreadDisplay,
  path: string,
  diff: CodeTab['diff'],
): [inline: ReviewThread[], outdated: ReviewThread[]] {
  const { mode, hidden } = display.state;
  return useMemo(() => {
    const mine = diff
      ? visibleThreads(
          { mode, hidden },
          threads.filter((t) => t.path === path && !t.fileLevel), // a file-level thread has no line (#23)
        )
      : [];
    return [mine.filter((t) => !t.outdated), mine.filter((t) => t.outdated)];
  }, [threads, diff, path, mode, hidden]);
}

// GitHub no longer places these on a line of the current diff, so they can't go inline.
function OutdatedThreads({
  threads,
  display,
}: {
  threads: ReviewThread[];
  display: ThreadDisplay;
}) {
  if (threads.length === 0) return null;
  return (
    <section aria-label="Outdated comments">
      <h3>Outdated comments</h3>
      {threads.map((t) => (
        <div key={t.id}>
          <small>
            {t.side === 'LEFT' ? 'base' : 'head'} line {t.line}
          </small>
          <DisplayedThread thread={t} display={display} />
        </div>
      ))}
    </section>
  );
}
