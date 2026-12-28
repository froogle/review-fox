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
import { type JSX, type ReactNode, useEffect, useLayoutEffect, useMemo, useState } from 'react';

import type { Draft, LineRange, ReviewThread } from '../api';
import { useExplainWidget } from '../ask/explainWidget';
import type { Reveal } from '../sessionState/reviewFocus';
import { defineDiffTheme, DIFF_THEME, monacoFontSize } from './diffTheme';
import { useDraftLines } from './draftLines';
import type { EditorGeometry } from './DraftMargin';
import { fittedOptions, useFitLines, useShownLines } from './fitLines';
import { languageFor } from './monacoLanguage';
import { useReveal } from './reveal';
import { useSelectionInView } from './selectionInView';
import type { ThreadDisplay } from './threadDisplay';
import { useThreadZones } from './threadZones';
import { wrapFor } from './wrapFor';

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

export interface EditorProps {
  path: string;
  drafts: Draft[];
  onSelectLines: (range: LineRange) => void;
  commenting: LineRange | null;
  reveal: Reveal | null;
  currentDraftId: number | null;
  onSelectDraft: (id: number) => void;
  onGeometry: (geometry: EditorGeometry | null) => void;
  sessionId: number;
  fit: LineRange | null;
  onFitHeight: (px: number) => void;
}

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
  const changes = useLineChanges(editor);
  const [shown, onLast] = useShownLines(props.fit);
  const wrap = useMemo(
    () => wrapFor({ head: modified, base: original, fit: shown, changes }),
    [original, modified, shown, changes],
  );
  const threadZones = useThreadZones(editor, threads, threadDisplay);
  const explain = useHeadEditor(editor?.getModifiedEditor() ?? null, props, onLast, editor);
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
          stickyScroll: { enabled: false },
          ...fittedOptions(props.fit, wrap),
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

export function CodeEditor({ content, ...props }: EditorProps & { content: string }): JSX.Element {
  const { path } = props;
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const language = languageFor(path);
  const [shown, onLast] = useShownLines(props.fit);
  const explain = useHeadEditor(editor, props, onLast);
  const wrap = useMemo(
    () => wrapFor({ head: content, base: null, fit: shown, changes: null }),
    [content, shown],
  );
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
          ...fittedOptions(props.fit, wrap),
        }}
        onMount={setEditor}
      />
      {explain}
    </>
  );
}

function useHeadEditor(
  editor: monaco.editor.ICodeEditor | null,
  props: EditorProps,
  onLast: (last: number) => void,
  diff?: monaco.editor.IDiffEditor | null, // when `editor` is a diff's head side
): ReactNode {
  const { path, drafts, onSelectLines, currentDraftId, onSelectDraft } = props;
  useDraftLines(editor, drafts, onSelectLines, currentDraftId, onSelectDraft);
  useReveal(editor, props.reveal, diff);
  useFitLines(editor, props.fit, props.onFitHeight, onLast, diff);
  useGeometry(editor, props.onGeometry);
  useSelectionInView(editor, props.commenting, props.fit !== null);
  return useExplainWidget(editor, props.sessionId, path, onSelectLines, props.commenting, diff);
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

function useLineChanges(editor: monaco.editor.IStandaloneDiffEditor | null) {
  const [changes, setChanges] = useState<monaco.editor.ILineChange[] | null>(null);
  useEffect(() => {
    if (!editor) return;
    const sub = editor.onDidUpdateDiff(() => setChanges(editor.getLineChanges()));
    return () => sub.dispose();
  }, [editor]);
  return changes;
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
