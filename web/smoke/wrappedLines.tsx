import '../styles/index.css';
import '../styles/themes.css';

import * as monaco from 'monaco-editor';
import { type JSX, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import type { Draft, LineRange } from '../api';
import { CodeEditor, DiffEditor, type EditorProps } from '../code/DiffEditor';
import { lastShown } from '../code/fitRows';
import { useThreadDisplay } from '../code/threadDisplay';
import { ReviewFocusProvider } from '../sessionState/reviewFocus';
import { aDraft, aReviewFocus, aThread } from '../testing/builders';

const SLACK_PX = 1;
const SIDEWAYS_SCROLL_PX = 400;
const BUBBLE_SCROLL_PX = 300;
const BUBBLE_SETTLE_FRAMES = 5;
const VIEW_WIDTH_PX = 590;
const FULL_VIEW_HEIGHT_PX = 300;
const CELL_WIDTHS = [48, 660, 95];

const padCell = (text: string, i: number) => ' '.concat(text).padEnd(CELL_WIDTHS[i] ?? 0);
const tableRow = (cells: string[]) => `|${cells.map(padCell).join('|')}|`;
const separator = `|${CELL_WIDTHS.map((w, i) => padCell('-'.repeat(w - 2), i)).join('|')}|`;

const paragraph = (topic: string) =>
  `${topic} is described here in one long line of prose, the way Markdown files are usually written, so that the editor has to wrap it onto several rows to show all of it. Nothing in this paragraph is padded with runs of spaces, and it reads best when it wraps at word boundaries.`;

const docs = [
  '# Notes',
  '',
  paragraph('The first topic'),
  '',
  paragraph('The second topic'),
  paragraph('The third topic'),
  '',
  tableRow(['Module', 'Responsibility', 'Public interface']),
  separator,
  tableRow([
    '`main.ts`',
    'Process startup: reads `process.env` and flags, picks the agent runner, starts the server, opens the browser, handles SIGINT/SIGTERM.',
    '`main`',
  ]),
  tableRow(['`cliOptions.ts`', 'Flag/env/default precedence; reachable URLs.', '`parseOptions`']),
  tableRow(['`start.ts`', 'Binds the server and serves `web/dist`.', '`startServer`']),
  tableRow([
    '`app.ts`',
    'Composition root: database, GitHub adapter, session store, lifecycle hooks, the error handler; registers the route modules.',
    '`buildApp(AppOptions)`',
  ]),
  tableRow([
    '`routes/`',
    'One module per feature, each registering its routes.',
    '`register*Routes`',
  ]),
].join('\n');

const prose = ['# Prose', '', paragraph('The linked line'), '', paragraph('The last line')].join(
  '\n',
);

const baseTable = [
  '# Modules',
  '',
  '| Module | Role |',
  '| --- | --- |',
  '| `main.ts` | Starts the process. |',
  tableRow(['`cliOptions.ts`', 'Flag/env/default precedence; reachable URLs.', '`parseOptions`']),
  '| `start.ts` | Serves the app. |',
  '| `app.ts` | Builds the app. |',
].join('\n');
const headTable = baseTable
  .split('\n')
  .filter((l) => !l.startsWith('| `cliOptions.ts`'))
  .join('\n');

interface Outline {
  name: string;
  top: string;
  bottom: string;
  line: number;
  endLine: number;
  colour: string;
  widthPx: number;
}

interface Expected {
  outlines: Outline[];
  wraps: number[];
  short: number[];
  table: number[];
  deletedRows?: number;
  fit: LineRange | null;
  wrap: 'on' | 'off';
}

const draftColour = (d: Draft) => (d.onDiff ? '--draft-on' : '--draft-off');

const draftOutline = (name: string, d: Draft, current: boolean): Outline => {
  const kind = current ? '.rb-draft-current' : ':not(.rb-draft-current)';
  return {
    name,
    top: `.rb-draft-top${kind}`,
    bottom: `.rb-draft-bottom${kind}`,
    line: d.line,
    endLine: d.endLine,
    colour: current ? '--accent' : draftColour(d),
    widthPx: current ? 2 : 1,
  };
};

const paragraphDraft = aDraft({ id: 1, file: 'notes.md', line: 3, endLine: 3, onDiff: true });
const twoLineDraft = aDraft({ id: 2, file: 'notes.md', line: 5, endLine: 6, onDiff: false });
const tableDraft = aDraft({ id: 3, file: 'table.md', line: 10, endLine: 10, onDiff: true });
const pastEndDraft = aDraft({ id: 4, file: 'prose.md', line: 40, endLine: 41, onDiff: false });
const diffDraft = aDraft({ id: 5, file: 'modules.md', line: 6, endLine: 6, onDiff: true });
const diffThreads = [aThread({ id: 'd', path: 'modules.md', line: 5, side: 'RIGHT' })];

const FIT_A: LineRange = { line: 3, endLine: 6 };
const FIT_B: LineRange = { line: 10, endLine: 10 };
const FIT_D: LineRange = { line: 4, endLine: 6 };
const FIT_E: LineRange = { line: 6, endLine: 6 };
const TARGET_LINE = 3;

const EXPECTED: Record<string, Expected> = {
  a: {
    outlines: [
      draftOutline('the current draft', paragraphDraft, true),
      draftOutline('the two-line draft', twoLineDraft, false),
    ],
    wraps: [3, 5, 6],
    short: [1],
    table: [],
    fit: FIT_A,
    wrap: 'on',
  },
  b: {
    outlines: [draftOutline('the draft on a table row', tableDraft, false)],
    wraps: [],
    short: [],
    table: [8, 9, 10, 11, 12, 13, 14],
    fit: FIT_B,
    wrap: 'off',
  },
  c: {
    outlines: [
      {
        name: 'the go-to-line target',
        top: '.rb-link-target-top',
        bottom: '.rb-link-target-bottom',
        line: TARGET_LINE,
        endLine: TARGET_LINE,
        colour: '--accent',
        widthPx: 2,
      },
      draftOutline('the draft past the end', pastEndDraft, false),
    ],
    wraps: [3, 5],
    short: [1],
    table: [],
    fit: null,
    wrap: 'on',
  },
  d: {
    outlines: [draftOutline('the current draft', diffDraft, true)],
    wraps: [],
    short: [],
    table: [3, 4, 5, 6, 7],
    deletedRows: 1,
    fit: FIT_D,
    wrap: 'off',
  },
  e: {
    outlines: [],
    wraps: [],
    short: [],
    table: [8, 9, 10, 11, 12, 13],
    fit: FIT_E,
    wrap: 'off',
  },
};

const noop = () => undefined;
const head: Omit<EditorProps, 'path' | 'fit' | 'onFitHeight'> = {
  drafts: [],
  onSelectLines: noop,
  commenting: null,
  reveal: null,
  currentDraftId: null,
  onSelectDraft: noop,
  onGeometry: noop,
  sessionId: 1,
};

function View(props: {
  name: string;
  title: string;
  fixedHeight?: number;
  children: (onFitHeight: (px: number) => void) => ReactNode;
}): JSX.Element {
  const [fitHeight, setFitHeight] = useState(0);
  return (
    <section data-smoke={props.name} style={{ width: VIEW_WIDTH_PX }}>
      <h2 style={{ fontSize: 13, margin: '8px 0 4px' }}>{props.title}</h2>
      <div style={{ height: props.fixedHeight ?? fitHeight, position: 'relative' }}>
        {props.children(setFitHeight)}
      </div>
    </section>
  );
}

function Harness(): JSX.Element {
  const display = useThreadDisplay();
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'auto auto', gap: 12, padding: 8 }}>
      <div>
        <View name="a" title="A: fitted on prose, drafts on wrapped lines">
          {(onFitHeight) => (
            <CodeEditor
              {...head}
              path="notes.md"
              content={docs}
              drafts={[paragraphDraft, twoLineDraft]}
              currentDraftId={paragraphDraft.id}
              fit={FIT_A}
              onFitHeight={onFitHeight}
            />
          )}
        </View>
        <View name="b" title="B: fitted on a padded table row">
          {(onFitHeight) => (
            <CodeEditor
              {...head}
              path="table.md"
              content={docs}
              drafts={[tableDraft]}
              fit={FIT_B}
              onFitHeight={onFitHeight}
            />
          )}
        </View>
      </div>
      <div>
        <View name="c" title="C: full view, go-to-line target" fixedHeight={FULL_VIEW_HEIGHT_PX}>
          {(onFitHeight) => (
            <CodeEditor
              {...head}
              path="prose.md"
              content={prose}
              drafts={[pastEndDraft]}
              reveal={{ file: 'prose.md', line: TARGET_LINE, from: 1 }}
              fit={null}
              onFitHeight={onFitHeight}
            />
          )}
        </View>
        <View name="d" title="D: fitted diff, padded row removed">
          {(onFitHeight) => (
            <DiffEditor
              {...head}
              path="modules.md"
              original={baseTable}
              modified={headTable}
              threads={diffThreads}
              threadDisplay={display}
              drafts={[diffDraft]}
              currentDraftId={diffDraft.id}
              fit={FIT_D}
              onFitHeight={onFitHeight}
            />
          )}
        </View>
        <View name="e" title="E: fitted on prose, table in the lines below">
          {(onFitHeight) => (
            <CodeEditor
              {...head}
              path="below.md"
              content={docs}
              fit={FIT_E}
              onFitHeight={onFitHeight}
            />
          )}
        </View>
      </div>
    </div>
  );
}

interface Row {
  top: number;
  text: string;
}

const sectionOf = (name: string) => document.querySelector(`[data-smoke=${CSS.escape(name)}]`);

function headEditor(section: Element): monaco.editor.ICodeEditor | undefined {
  const diff = monaco.editor
    .getDiffEditors()
    .find((d) => section.contains(d.getContainerDomNode()));
  return (
    diff?.getModifiedEditor() ??
    monaco.editor.getEditors().find((e) => section.contains(e.getContainerDomNode()))
  );
}

function rowsOf(editor: monaco.editor.ICodeEditor, line: number): Row[] {
  const model = editor.getModel();
  if (!model) return [];
  const content = model.getLineContent(line);
  const editorTop = editor.getDomNode()?.getBoundingClientRect().top ?? 0;
  const rows = new Map<number, string>();
  for (let column = 1; column <= Math.max(content.length, 1); column++) {
    const at = editor.getScrolledVisiblePosition({ lineNumber: line, column });
    if (!at) continue;
    const top = editorTop + at.top;
    rows.set(top, (rows.get(top) ?? '') + (content[column - 1] ?? ''));
  }
  return [...rows].map(([top, text]) => ({ top, text })).toSorted((a, b) => a.top - b.top);
}

const SHADOW = /(rgba?\([^)]*\)) (-?[\d.]+)px (-?[\d.]+)px [\d.]+px -?[\d.]+px inset/g;

const shadowsOf = (el: Element) =>
  [...getComputedStyle(el).boxShadow.matchAll(SHADOW)].map((m) => ({
    colour: m[1],
    x: Number(m[2]),
    y: Number(m[3]),
  }));

function colourOf(cssVar: string): string {
  const probe = document.createElement('span');
  probe.style.color = `var(${cssVar})`;
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}

const drawsEdge = (el: Element, colour: string, y: number) =>
  shadowsOf(el).some((s) => s.x === 0 && s.y === y && s.colour === colour);

const drawsTopOrBottom = (el: Element) => shadowsOf(el).some((s) => s.y !== 0);

function spansRow(el: Element): boolean {
  const box = el.getBoundingClientRect();
  const row = el.parentElement?.getBoundingClientRect();
  if (!row) return false;
  return Math.abs(box.left - row.left) <= SLACK_PX && Math.abs(box.width - row.width) <= SLACK_PX;
}

function edgeProblems(
  section: Element,
  editor: monaco.editor.ICodeEditor,
  o: Outline,
  side: 'top' | 'bottom',
): string[] {
  const edges = [...section.querySelectorAll(side === 'top' ? o.top : o.bottom)];
  if (edges.length !== 1) return [`${o.name} has ${edges.length} ${side} edges, want 1`];
  const [edge] = edges;
  if (!edge) return [];
  const lineCount = editor.getModel()?.getLineCount() ?? 0;
  const colour = colourOf(o.colour);
  const problems: string[] = [];
  if (!drawsEdge(edge, colour, side === 'top' ? o.widthPx : -o.widthPx))
    problems.push(`${o.name}'s ${side} edge is not drawn as a ${o.widthPx}px ${o.colour} line`);
  if (!spansRow(edge)) problems.push(`${o.name}'s ${side} edge does not span the row`);
  const line = Math.min(side === 'top' ? o.line : o.endLine, lineCount);
  const rows = rowsOf(editor, line);
  const edgeTop = edge.getBoundingClientRect().top;
  const onRow = (row: Row | undefined) => row && Math.abs(edgeTop - row.top) <= SLACK_PX;
  if (side === 'top' && o.line > lineCount) {
    if (!rows.some(onRow)) problems.push(`${o.name}'s top edge is not on line ${line}`);
  } else if (!onRow(side === 'top' ? rows[0] : rows.at(-1))) {
    const where = side === 'top' ? 'first' : 'last';
    problems.push(`${o.name}'s ${side} edge is not on the ${where} row of line ${line}`);
  }
  return problems;
}

function rowProblems(editor: monaco.editor.ICodeEditor, e: Expected): string[] {
  const rows = (line: number) => rowsOf(editor, line);
  return [
    ...e.wraps
      .filter((l) => rows(l).length <= 1)
      .map((l) => `line ${l} takes one row; the long line should wrap`),
    ...[...e.short, ...e.table]
      .map((l) => ({ l, n: rows(l).length }))
      .filter(({ n }) => n !== 1)
      .map(({ l, n }) => `line ${l} takes ${n} rows, want 1`),
    ...e.table
      .map((l) => ({ l, blank: rows(l).filter((r) => r.text.trim() === '').length }))
      .filter(({ blank }) => blank > 0)
      .map(({ l, blank }) => `line ${l} has ${blank} rows of only spaces`),
  ];
}

function deletedRowProblems(section: Element, want: number | undefined): string[] {
  if (want === undefined) return [];
  const rows = [...section.querySelectorAll(':scope .editor.modified .view-zones .view-line')];
  const blank = rows.filter((r) => r.textContent.trim() === '').length;
  return [
    ...(rows.length === want ? [] : [`the removed lines take ${rows.length} rows, want ${want}`]),
    ...(blank > 0 ? [`the removed lines have ${blank} rows of only spaces`] : []),
  ];
}

function fitProblems(editor: monaco.editor.ICodeEditor, fit: LineRange | null): string[] {
  const dom = editor.getDomNode();
  if (!fit || !dom) return [];
  const lines = editor.getModel()?.getLineCount() ?? fit.endLine;
  const top = editor.getTopForLineNumber(fit.line);
  const rowHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
  const tall = (line: number) => editor.getBottomForLineNumber(line) - top;
  const last = lastShown(Math.min(fit.endLine, lines), lines, tall, rowHeight);
  const layout = editor.getLayoutInfo();
  const box = dom.getBoundingClientRect();
  if (editor.getScrollWidth() <= layout.contentWidth)
    return Math.abs(box.height - tall(last)) > SLACK_PX
      ? [`the view is ${box.height}px tall, want ${tall(last)}px: the rows it shows, no gap`]
      : [];
  const lastRow = rowsOf(editor, last).at(-1);
  const barTop = box.bottom - layout.horizontalScrollbarHeight;
  return lastRow && lastRow.top + rowHeight > barTop + SLACK_PX
    ? [`line ${last}, the last shown line, is under the sideways scrollbar`]
    : [];
}

function viewProblems(name: string, e: Expected): string[] {
  const section = sectionOf(name);
  const editor = section && headEditor(section);
  if (!section || !editor) return [`view ${name} has no editor`];
  const plainEdges = [...section.querySelectorAll('.rb-draft-sides, .rb-link-target')].filter(
    drawsTopOrBottom,
  ).length;
  return [
    ...e.outlines.flatMap((o) => [
      ...edgeProblems(section, editor, o, 'top'),
      ...edgeProblems(section, editor, o, 'bottom'),
    ]),
    ...(plainEdges > 0
      ? [`${plainEdges} side or tint marks draw a top or bottom edge, want none`]
      : []),
    ...rowProblems(editor, e),
    ...deletedRowProblems(section, e.deletedRows),
    ...fitProblems(editor, e.fit),
  ].map((p) => `${name.toUpperCase()}: ${p}`);
}

function diffComputed(diff: monaco.editor.IDiffEditor | undefined): boolean {
  if (!diff) return true;
  return diff.getLineChanges() !== null;
}

function wrapOf(name: string): string {
  const section = sectionOf(name);
  const editor = section && headEditor(section);
  return editor ? editor.getOption(monaco.editor.EditorOption.wordWrap) : 'no editor';
}

const wrapProblems = () =>
  Object.entries(EXPECTED)
    .filter(([name, e]) => wrapOf(name) !== e.wrap)
    .map(([name, e]) => `${name.toUpperCase()}: wrap is ${wrapOf(name)}, want ${e.wrap}`);

function ready(): boolean {
  return Object.entries(EXPECTED).every(([name, e]) => {
    const section = sectionOf(name);
    const editor = section && headEditor(section);
    const diff = monaco.editor
      .getDiffEditors()
      .find((d) => section?.contains(d.getContainerDomNode()));
    return (
      editor &&
      (e.outlines.length === 0 ||
        section.querySelector('.rb-draft-on-gutter, .rb-draft-off-gutter')) &&
      diffComputed(diff) &&
      wrapOf(name) === e.wrap
    );
  });
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

async function bubbleSettled(): Promise<void> {
  for (let i = 0; i < BUBBLE_SETTLE_FRAMES; i++) await nextFrame();
}

function threadButtonsOutside(card: Element, box: DOMRect): number {
  return [...card.querySelectorAll('button')].filter((b) => {
    const r = b.getBoundingClientRect();
    return r.left < box.left - SLACK_PX || r.right > box.right + SLACK_PX;
  }).length;
}

async function threadScrollProblems(): Promise<string[]> {
  const section = sectionOf('d');
  const editor = section && headEditor(section);
  const card = section?.querySelector('.review-thread');
  const box = editor?.getDomNode()?.getBoundingClientRect();
  if (!editor || !card || !box) return ['D: no thread card in the view'];
  const before = card.getBoundingClientRect().left;
  editor.setScrollLeft(SIDEWAYS_SCROLL_PX);
  await nextFrame();
  await nextFrame();
  const scrolled = editor.getScrollLeft();
  const after = card.getBoundingClientRect().left;
  const outside = threadButtonsOutside(card, box);
  editor.setScrollLeft(0);
  await nextFrame();
  return [
    ...(scrolled > 0 ? [] : ['the view does not scroll sideways']),
    ...(Math.abs(after - before) <= SLACK_PX
      ? []
      : [
          `the thread card moved ${after - before}px sideways when the view scrolled ${scrolled}px`,
        ]),
    ...(outside > 0 ? [`${outside} of the thread's buttons are outside the editor`] : []),
  ].map((p) => `D: ${p}`);
}

function bubbleProblems(
  section: Element,
  editor: monaco.editor.ICodeEditor,
  line: number,
): string[] {
  const bubble = section.querySelector('.explain-actions');
  const box = editor.getDomNode()?.getBoundingClientRect();
  if (!box || !bubble?.isConnected) return ['no Comment / Ask bubble in the view'];
  const b = bubble.getBoundingClientRect();
  const rowHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
  const inside =
    b.width > 0 &&
    b.left >= box.left - SLACK_PX &&
    b.right <= box.right + SLACK_PX &&
    b.top >= box.top - SLACK_PX &&
    b.bottom <= box.bottom + SLACK_PX;
  const covers = rowsOf(editor, line).some(
    (r) => b.top < r.top + rowHeight - SLACK_PX && b.bottom > r.top + SLACK_PX,
  );
  return [
    ...(inside
      ? []
      : [`the Comment / Ask bubble is outside the editor (left ${b.left}px, top ${b.top}px)`]),
    ...(covers ? [`the Comment / Ask bubble covers line ${line}`] : []),
  ];
}

async function selectedRowProblems(): Promise<string[]> {
  const section = sectionOf('b');
  const editor = section && headEditor(section);
  const line = FIT_B.line;
  const model = editor?.getModel();
  if (!section || !editor || !model) return ['B: no editor'];
  const maxColumn = model.getLineMaxColumn(line);
  editor.setSelection(new monaco.Selection(line, 1, line, maxColumn));
  await bubbleSettled();
  const atStart = bubbleProblems(section, editor, line);
  editor.setScrollLeft(BUBBLE_SCROLL_PX);
  await bubbleSettled();
  const scrolled = editor.getScrollLeft();
  const atScrolled = bubbleProblems(section, editor, line);
  return [
    ...atStart,
    ...(scrolled > 0 ? [] : ['the view does not scroll sideways']),
    ...atScrolled.map((p) => `${p}, scrolled ${scrolled}px`),
  ].map((p) => `B: ${p}`);
}

function clearSelectedRow(): void {
  const section = sectionOf('b');
  const editor = section && headEditor(section);
  editor?.setSelection(new monaco.Selection(1, 1, 1, 1));
  editor?.setScrollLeft(0);
}

Object.assign(window, {
  smokeReady: ready,
  smokeSelectedRow: selectedRowProblems,
  smokeClearSelectedRow: clearSelectedRow,
  smokeThreadScroll: threadScrollProblems,
  smokeWraps: wrapProblems,
  smokeWrappedLines: () => Object.entries(EXPECTED).flatMap(([name, e]) => viewProblems(name, e)),
});

const root = document.querySelector('#root');
if (!root) throw new Error('the harness page has no #root element');
createRoot(root).render(
  <ReviewFocusProvider value={aReviewFocus()}>
    <Harness />
  </ReviewFocusProvider>,
);
