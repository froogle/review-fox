import {
  DiffEditor as MonacoDiffEditor,
  Editor as MonacoEditor,
  loader,
} from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';
import { type JSX, type ReactNode, useEffect, useLayoutEffect, useState } from 'react';

import type { Draft, LineRange, ReviewThread } from '../api';
import { useExplainWidget } from '../ask/explainWidget';
import type { Reveal } from '../sessionState/reviewFocus';
import { defineDiffTheme, DIFF_THEME, monacoFontSize } from './diffTheme';
import { useDraftLines } from './draftLines';
import type { EditorGeometry } from './DraftMargin';
import { languageFor } from './monacoLanguage';
import type { ThreadDisplay } from './threadDisplay';
import { useThreadZones } from './threadZones';

// Bundle Monaco locally instead of @monaco-editor/react's default CDN load. Workers come from
// Vite `?worker` imports: Monaco's own editor worker URL (`new URL(...)` outside `new Worker`)
// is copied unbundled by Vite, so in the built app it failed to load and diffs had no tint. Once
// getWorker is defined Monaco asks it for every worker, so the language-service labels are
// covered too. Syntax colouring itself is Monarch on the main thread; each grammar is its own
// lazy chunk (registered by the `monaco-editor` entry, loaded when a model uses it).
// Monaco reads its environment only from this global, and needs it before any editor mounts.
// eslint-disable-next-line unicorn/no-top-level-side-effects, unicorn/no-global-object-property-assignment -- Monaco's configuration hook is this global (see above)
self.MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === 'json') return new JsonWorker();
    if (['css', 'scss', 'less'].includes(label)) return new CssWorker();
    if (['html', 'handlebars', 'razor'].includes(label)) return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};
loader.config({ monaco });

// What both editors take, for the head side (the only side the diff shows).
export interface EditorProps {
  path: string;
  drafts: Draft[]; // this file's drafts, decorated
  onSelectLines: (range: LineRange) => void; // head lines the user clicked or selected
  reveal: Reveal | null; // head line to scroll to ("Go to code")
  // Selection sync (spec §9) and the full-screen view's margin.
  currentDraftId: number | null; // highlighted more strongly than the other drafts
  onSelectDraft: (id: number) => void; // a click on a draft's lines
  onGeometry: (geometry: EditorGeometry | null) => void; // for aligning margin cards
  sessionId: number; // whose agent answers "Explain selection" (#25)
}

// Read-only inline diff: the head file with removed base lines interleaved (faint grey) and
// new code highlighted. Kept as a thin wrapper so tests can mock Monaco at this module boundary.
// Fills its container's height (the split's code pane).
export function DiffEditor({
  original,
  modified,
  threads,
  threadDisplay,
  ...props
}: EditorProps & {
  original: string;
  modified: string;
  threads: ReviewThread[]; // existing GitHub review threads, shown under their lines
  threadDisplay: ThreadDisplay; // which of them are expanded (#40)
}): JSX.Element {
  const { path } = props;
  const [editor, setEditor] = useState<monaco.editor.IStandaloneDiffEditor | null>(null);
  const language = languageFor(path);
  useDiffModels(editor);
  const threadZones = useThreadZones(editor, threads, threadDisplay);
  const explain = useHeadEditor(editor?.getModifiedEditor() ?? null, props, editor);
  return (
    <>
      <MonacoDiffEditor
        height="100%"
        theme={DIFF_THEME}
        beforeMount={defineDiffTheme}
        {...(language === undefined ? {} : { language })}
        originalModelPath={`base/${path}`}
        modifiedModelPath={`head/${path}`}
        original={original}
        modified={modified}
        keepCurrentOriginalModel // useDiffModels disposes them, after resetting the editor's model
        keepCurrentModifiedModel
        options={{
          fontSize: monacoFontSize(),
          readOnly: true,
          originalEditable: false,
          renderSideBySide: false,
          useInlineViewWhenSpaceIsLimited: false,
          renderMarginRevertIcon: false,
          renderGutterMenu: false,
          renderOverviewRuler: true,
          automaticLayout: true,
          stickyScroll: { enabled: false }, // its header overlapped the first lines in the code views
        }}
        onMount={(ed) => {
          // Inline mode still shows the base editor as a lane of base line numbers; hide it so
          // only the head file's numbers show.
          ed.getOriginalEditor().updateOptions({
            lineNumbers: 'off',
            folding: false,
            glyphMargin: false,
          });
          setEditor(ed);
        }}
      />
      {threadZones}
      {explain}
    </>
  );
}

// Read-only view of a file the PR didn't change (spec §8); lines can still be selected to comment.
export function CodeEditor({ content, ...props }: EditorProps & { content: string }): JSX.Element {
  const { path } = props;
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const language = languageFor(path);
  const explain = useHeadEditor(editor, props);
  return (
    <>
      <MonacoEditor
        height="100%"
        theme={DIFF_THEME}
        beforeMount={defineDiffTheme}
        path={`head/${path}`}
        {...(language === undefined ? {} : { language })}
        value={content}
        options={{
          fontSize: monacoFontSize(),
          readOnly: true,
          automaticLayout: true,
          minimap: { enabled: false },
          stickyScroll: { enabled: false },
        }}
        onMount={setEditor}
      />
      {explain}
    </>
  );
}

// What both editors do on the head side. Returns the Explain widget. The reveal comes before the
// widget, whose Back to Explain then has the last word on the scroll (see explainWidget.tsx).
function useHeadEditor(
  editor: monaco.editor.ICodeEditor | null,
  props: EditorProps,
  diff?: monaco.editor.IDiffEditor | null, // when `editor` is a diff's head side
): ReactNode {
  const { path, drafts, onSelectLines, currentDraftId, onSelectDraft } = props;
  useDraftLines(editor, drafts, onSelectLines, currentDraftId, onSelectDraft);
  useReveal(editor, props.reveal);
  useGeometry(editor, props.onGeometry);
  return useExplainWidget(editor, props.sessionId, path, onSelectLines, diff);
}

// @monaco-editor/react disposes the diff's models before the diff editor on unmount, which Monaco
// reports as "TextModel got disposed before DiffEditorWidget model got reset". Its keepCurrent*
// flags hand the models to us: reset the editor's model first, then dispose them. The models are
// captured while the editor is alive, so this works whichever of the two cleanups runs first.
function useDiffModels(editor: monaco.editor.IStandaloneDiffEditor | null) {
  useEffect(() => {
    if (!editor) return;
    let models = editor.getModel();
    const sub = editor.onDidChangeModel(() => (models = editor.getModel() ?? models));
    return () => {
      sub.dispose();
      try {
        editor.setModel(null);
      } catch {
        // already disposed by the library's own cleanup
      }
      models?.original.dispose();
      models?.modified.dispose();
    };
  }, [editor]);
}

// Handed up in a layout effect, so the margin has it in the commit that shows the editor.
function useGeometry(
  editor: monaco.editor.ICodeEditor | null,
  onGeometry: EditorProps['onGeometry'],
) {
  useLayoutEffect(() => {
    if (!editor) return;
    onGeometry(monacoGeometry(editor));
    return () => onGeometry(null);
  }, [editor, onGeometry]);
}

function monacoGeometry(editor: monaco.editor.ICodeEditor): EditorGeometry {
  return {
    lineCount: () => editor.getModel()?.getLineCount() ?? 0,
    lineTop: (line) => editor.getTopForLineNumber(line) - editor.getScrollTop(),
    scrollBy: (dy) => editor.setScrollTop(editor.getScrollTop() + dy),
    subscribe(onChange) {
      const subs = [
        editor.onDidScrollChange(onChange),
        editor.onDidContentSizeChange(onChange),
        editor.onDidLayoutChange(onChange),
      ];
      return () => {
        for (const s of subs) s.dispose();
      };
    },
  };
}

// Every jump makes a new `reveal`, so jumping to the same line again scrolls there again.
function useReveal(editor: monaco.editor.ICodeEditor | null, reveal: Reveal | null) {
  useEffect(() => {
    if (!editor || !reveal) return;
    editor.revealLineInCenter(reveal.line);
    editor.setPosition({ lineNumber: reveal.line, column: 1 });
  }, [editor, reveal]);
}
