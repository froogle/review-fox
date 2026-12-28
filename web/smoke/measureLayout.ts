import { MAX_TEXT_SCALE } from '../diagram/layout/edgeLabels';

export interface Expected {
  list?: boolean;
  code?: boolean;
  full?: boolean;
  map: 'alone' | 'beside' | 'hidden';
  rail?: number;
  scrolls?: boolean;
  drawer?: boolean;
  confirm?: boolean;
  expanded?: boolean;
  linked?: boolean;
  progress?: boolean;
  finished?: boolean;
}

export const SLACK = 1;
const MIN = { rail: 222, main: 480, map: 240, code: 360 };
export const wait = (ms: number): Promise<unknown> => new Promise((r) => setTimeout(r, ms));

export const find = (selector: string, root: ParentNode = document): HTMLElement | null =>
  root.querySelector<HTMLElement>(selector);
export const findAll = (selector: string, root: ParentNode = document): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(selector),
];
const need = (selector: string, root: ParentNode = document): HTMLElement => {
  const el = find(selector, root);
  if (!el) throw new Error(`the page has no ${selector}`);
  return el;
};
const shown = (el: HTMLElement | null): el is HTMLElement =>
  el !== null && el.getClientRects().length > 0;
export const nameOf = (el: HTMLElement): string =>
  el.getAttribute('aria-label') ?? (el.textContent.trim() || el.title);

const RAIL = 'nav[aria-label="Session"]';
export const DRAFTS = 'section[aria-label="Drafts"]';
const SWITCH = '[role=group][aria-label="Show"]';
const MAP = 'section[aria-label="System diagram"]';
const MAP_NODES = `${MAP} button[aria-label^="Open "]`;
export const CODE = 'section[aria-label^="Code of "]';
export const MARGIN = 'aside[aria-label="Drafts beside the code"]';
const CARDS = `${DRAFTS} [data-draft-id]`;
const THREADS = `${DRAFTS} li.review-card[aria-label^="Thread by"]`;
const FOLLOW_UP_DRAFTS = 'ul[aria-label="Follow-up drafts"] > [data-draft-id]';
const PROGRESS = `${DRAFTS} section[aria-label="Review progress"]`;
const EXPANDED = 'section[aria-label="Code under the draft"]';
const POST_ROW = '.session-drafts-footer > .stack';
const FINISHED = '.session-drafts-footer > .review-finished';

export async function waitForSession(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if ((find(CARDS) ?? find(PROGRESS)) && find('article[aria-label="Security"]')) {
      await wait(500);
      return;
    }
    await wait(100);
  }
  throw new Error('the session view did not load');
}

export async function press(name: string): Promise<void> {
  const controls = findAll('button, a[role=button], [aria-label], .review-card-title');
  const control =
    controls.find((el) => el.getAttribute('aria-label') === name) ??
    controls.find((el) => el.textContent.trim() === name || el.title === name);
  if (!control) throw new Error(`no control named ${name}`);
  control.click();
  await wait(1000);
  for (let i = 0; i < 100 && find(CODE) && !find(`${CODE} .view-line`); i++) await wait(100);
  for (let i = 0; i < 100 && find(EXPANDED) && !find(`${EXPANDED} .view-line`); i++)
    await wait(100);
  for (let i = 0; i < 100 && shown(find(MAP)) && !find(MAP_NODES); i++) await wait(100);
  if (shown(find(MAP))) await wait(500);
}

export async function slideOverflowProblems(name: string): Promise<string[]> {
  const body = need('.session-body');
  const control = findAll('[aria-label], button').find(
    (el) => el.getAttribute('aria-label') === name || el.textContent.trim() === name,
  );
  if (!control) return [`no control named ${name}`];
  control.click();
  let widest = 0;
  const until = performance.now() + 300;
  while (performance.now() < until) {
    widest = Math.max(widest, body.scrollWidth - body.clientWidth);
    await new Promise(requestAnimationFrame);
  }
  if (!find(CODE)) return ['the code pane did not open'];
  return widest > 0
    ? [`the area under the header overflows ${px(widest)} sideways as the code pane slides in`]
    : [];
}

const RERUN_DIALOG = '[role=dialog][aria-label="Re-run everything"]';
const FIRST_AGENT = 'aside[aria-label="Agents"] article';

function inWindowProblem(el: HTMLElement, name: string, owner = 'the confirm'): string | null {
  const r = el.getBoundingClientRect();
  const inside =
    r.left >= -SLACK &&
    r.top >= -SLACK &&
    r.right <= window.innerWidth + SLACK &&
    r.bottom <= window.innerHeight + SLACK;
  if (!inside) return `${owner}'s ${name} is not fully inside the window`;
  const hit = coveredBy(el);
  return hit === null ? null : `${owner}'s ${name} is ${hit}`;
}

const PROMPT_DIALOG = '[role=dialog][aria-label$=" instructions"]';
const PROMPT_CONTROLS = ['✕', 'Save', 'Reset to default', 'Cancel'];

export function promptProblems(): string[] {
  const dialog = find(PROMPT_DIALOG);
  if (!dialog) return ['the prompt dialog is not open'];
  const textarea = find('textarea', dialog);
  if (!textarea) return ['the prompt dialog shows no editable prompt'];
  const body = need('.prompt-body', dialog);
  const box = dialog.getBoundingClientRect();
  const area = textarea.getBoundingClientRect();
  const railRight = need('.session-rail').getBoundingClientRect().right;
  const buttons = findAll('button', dialog);
  const named = (label: string) =>
    buttons.find((b) => (label === '✕' ? b.title === 'Close (Esc)' : nameOf(b) === label));
  return [
    ...(body.scrollHeight > body.clientHeight + SLACK
      ? []
      : ['the prompt is short enough to fit, so the check proves nothing']),
    ...(box.left < railRight - SLACK
      ? [`the prompt dialog starts ${px(railRight - box.left)} inside the rail`]
      : []),
    ...(area.left < box.left - SLACK || area.right > box.right + SLACK
      ? ["the prompt's text box is not inside the dialog"]
      : []),
    ...PROMPT_CONTROLS.map((label) => {
      const el = named(label);
      return el
        ? inWindowProblem(el, label, 'the prompt dialog')
        : `the prompt dialog has no ${label}`;
    }),
  ].filter((p): p is string => p !== null);
}

export function promptSaveErrorProblems(): string[] {
  const dialog = find(PROMPT_DIALOG);
  if (!dialog) return ['the prompt dialog is not open'];
  const error = find('[role=alert]', dialog);
  if (!error) return ['the prompt dialog shows no save error'];
  const body = need('.prompt-body', dialog);
  return [
    ...promptProblems(),
    inWindowProblem(error, 'save error', 'the prompt dialog'),
    body.scrollTop > SLACK ? `the prompt is scrolled ${px(body.scrollTop)} from its start` : null,
  ].filter((p): p is string => p !== null);
}

export async function rerunConfirmProblems(): Promise<string[]> {
  const dialog = find(RERUN_DIALOG);
  if (!dialog) return ['the re-run confirm is not open'];
  const box = dialog.getBoundingClientRect();
  const railRight = need('.session-rail').getBoundingClientRect().right;
  const buttons = findAll('button', dialog);
  const close = buttons.find((b) => b.title === 'Close (Esc)');
  const cancel = buttons.find((b) => nameOf(b) === 'Cancel');
  const controls = [
    {
      name: 'Re-run everything button',
      el: buttons.find((b) => nameOf(b) === 'Re-run everything'),
    },
    { name: 'Cancel button', el: cancel },
    { name: '✕', el: close },
  ];
  const problems = [
    ...(box.left < railRight - SLACK
      ? [`the confirm starts ${px(railRight - box.left)} inside the rail`]
      : []),
    ...(box.right > window.innerWidth + SLACK
      ? [`the confirm ends ${px(box.right - window.innerWidth)} past the window`]
      : []),
    ...controls.map(({ name, el }) =>
      el ? inWindowProblem(el, name) : `the confirm has no ${name}`,
    ),
  ].filter((p): p is string => p !== null);
  const openTop = need(FIRST_AGENT).getBoundingClientRect().top;
  (close ?? cancel)?.click();
  await wait(500);
  if (find(RERUN_DIALOG)) return [...problems, "the confirm's ✕ did not close it"];
  const closedTop = need(FIRST_AGENT).getBoundingClientRect().top;
  if (Math.abs(openTop - closedTop) > SLACK)
    problems.push(`the confirm pushes the first agent card down ${px(openTop - closedTop)}`);
  await press('Re-run everything');
  return problems;
}

const REBASE_FIRST = 'Rebase onto the new commits first';

async function confirmRerun(): Promise<string | null> {
  const dialog = find(RERUN_DIALOG);
  if (!dialog) return 'the re-run confirm is not open';
  const rebaseBox = findAll('label', dialog)
    .find((l) => l.textContent.includes(REBASE_FIRST))
    ?.querySelector('input');
  if (rebaseBox?.checked) rebaseBox.click();
  const primary = need('.btn-primary', dialog);
  for (let i = 0; i < 50 && primary.matches(':disabled'); i++) await wait(100);
  primary.click();
  await wait(1000);
  return null;
}

export async function rerunProgressProblems(runs: number): Promise<string[]> {
  const notOpen = await confirmRerun();
  if (notOpen !== null) return [notOpen];
  const box = find('.rerun-progress');
  const bar = box && find('progress', box);
  const count = `0 of ${runs} agents finished`;
  const wrongState = [
    ...(bar ? [] : ['the re-run progress has no progress bar']),
    ...(box?.textContent.includes(count) ? [] : [`the re-run progress does not say "${count}"`]),
    ...(box && find('[role=alert]', box) ? ['the re-run progress shows an error'] : []),
  ];
  if (!box || !bar || wrongState.length > 0) return wrongState;
  const rail = need('.session-rail');
  const railBox = rail.getBoundingClientRect();
  const inner = railBox.right - pixels(getComputedStyle(rail).paddingRight);
  return [
    ...[box, ...findAll('*', box)]
      .filter((el) => el.getBoundingClientRect().right > inner + SLACK)
      .map(
        (el) =>
          `the re-run progress's ${el.tagName.toLowerCase()} "${nameOf(el).slice(0, 40)}" ends ${px(
            el.getBoundingClientRect().right - inner,
          )} past the rail's content`,
      ),
    ...(rail.scrollWidth > rail.clientWidth + SLACK
      ? [`the rail scrolls sideways by ${px(rail.scrollWidth - rail.clientWidth)}`]
      : []),
    ...(bar.getBoundingClientRect().width > railBox.width + SLACK
      ? [
          `the re-run progress bar is ${px(bar.getBoundingClientRect().width)} wide, wider than the rail`,
        ]
      : []),
  ];
}

export async function waitForFinished(): Promise<void> {
  for (let i = 0; i < 100 && !shown(find(FINISHED)); i++) await wait(100);
}

export function layoutProblems(expected: Expected): string[] {
  const panels = [
    ...headerProblems(),
    ...railProblems(),
    ...agentsHeadProblems(),
    ...panelWidthProblems(expected),
    ...sidewaysProblems(expected),
    ...handleProblems(expected),
  ];
  if (expected.drawer === true) return [...panels, ...drawerProblems()];
  if (expected.confirm === true) return panels;
  return [
    ...panels,
    ...switchProblems(expected),
    ...mainProblems(expected),
    ...codeBarProblems(expected),
    ...cardProblems(expected),
    ...expandedProblems(expected),
    ...draftsWidthProblems(),
    ...openCardProblems(),
    ...editorProblems(),
    ...wrapProblems(),
    ...marginProblems(expected),
    ...progressProblems(expected),
    ...finishedProblems(expected),
    ...mapBarProblems(),
    ...diagramProblems(),
    ...diagramTextProblems(),
    ...draftDiagramProblems(),
    ...buttonLookProblems(),
    ...ligatureProblems(),
  ];
}

// "<what> is <why>", when there is something wrong with it.
const problem = (what: string, why: string | null): string[] =>
  why === null ? [] : [`${what} is ${why}`];

export const px = (n: number): string => `${Math.round(n)}px`;
const pixels = (value: string) => Number(value.replace('px', ''));

// How far `el` sticks out of `box` sideways; null when it is inside.
function sticksOut(el: HTMLElement, box: { left: number; right: number }): string | null {
  const r = el.getBoundingClientRect();
  if (r.left < box.left - SLACK) return `${px(box.left - r.left)} past the left edge`;
  if (r.right > box.right + SLACK) return `${px(r.right - box.right)} past the right edge`;
  return null;
}

// What a click on the middle of `el` (of its first `width` px, or of a wrapped link's first line)
// would hit, when that isn't `el`.
function coveredBy(el: HTMLElement, width?: number): string | null {
  const r = el.getClientRects()[0] ?? el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + (width ?? r.width) / 2, r.top + r.height / 2);
  if (el.contains(hit)) return null;
  return hit instanceof HTMLElement ? `under "${nameOf(hit).slice(0, 40)}"` : 'off screen';
}

const WINDOW = () => ({ left: 0, right: window.innerWidth });

const MAX_PILL = 100;
const WHOLE_TITLE = 1280;

function headerProblems(): string[] {
  const header = need('header');
  const title = need('h1', header);
  const meta = find('.session-meta', header);
  const pill = find('.badge', header);
  const metaShown = meta !== null && meta.getBoundingClientRect().width > SLACK;
  return [
    ...problem('the session header', sticksOut(header, WINDOW())),
    ...findAll('button', header).flatMap((b) =>
      problem(`header "${nameOf(b)}"`, sticksOut(b, WINDOW()) ?? coveredBy(b)),
    ),
    ...(title.scrollWidth > title.clientWidth + SLACK &&
    (metaShown || window.innerWidth >= WHOLE_TITLE)
      ? ['the PR title is cut']
      : []),
    ...(pill && pill.getBoundingClientRect().width > MAX_PILL
      ? [`the "${pill.textContent}" pill is ${px(pill.getBoundingClientRect().width)} wide`]
      : []),
  ];
}

const MIN_AGENT_NAME = 80;

function railProblems(): string[] {
  const rail = find(RAIL);
  if (!rail) return [];
  return [
    ...fileNameProblems(rail),
    ...findAll('article', rail).flatMap((card) => {
      const body = need('.card-body', card);
      const name = nameOf(card);
      const cut = findAll('.card-label, .card-sub', body).filter(
        (el) =>
          el.scrollWidth > el.clientWidth + SLACK || el.scrollHeight > el.clientHeight + SLACK,
      );
      const under = findAll('.agent-card-actions button, :scope > button', card).filter(
        (b) => b.getBoundingClientRect().top >= body.getBoundingClientRect().bottom - SLACK,
      );
      return [
        ...under.map((b) => `the ${name} card's "${nameOf(b)}" drops under its name`),
        ...(body.getBoundingClientRect().width < MIN_AGENT_NAME * fontScale()
          ? [`the ${name} card has ${px(body.getBoundingClientRect().width)} for its name`]
          : []),
        ...cut.map((el) => `the ${name} card cuts off "${el.textContent.slice(0, 40)}"`),
      ];
    }),
  ];
}

function onTwoLines(el: HTMLElement): boolean {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getClientRects().length > 1;
}

function agentsHeadProblems(): string[] {
  const head = find('aside[aria-label="Agents"] .agents-head');
  if (!head) return [];
  const title = need('h2', head);
  const bottom = title.getBoundingClientRect().bottom - SLACK;
  return [
    ...findAll(':scope > button', head)
      .filter(onTwoLines)
      .map((b) => `the Agents "${nameOf(b)}" button wraps`),
    ...findAll(':scope > :not(h2, button)', head)
      .filter((el) => getComputedStyle(el).position !== 'absolute')
      .filter((el) => el.getBoundingClientRect().top < bottom)
      .map((el) => `"${nameOf(el).slice(0, 40)}" sits beside the Agents heading`),
  ];
}

// The box that scrolls sideways around the panels, if one does.
function sidewaysScroller(): HTMLElement | null {
  for (let el = need('main').parentElement; el; el = el.parentElement) {
    const { overflowX } = getComputedStyle(el);
    if (el.scrollWidth > el.clientWidth && ['auto', 'scroll'].includes(overflowX)) return el;
  }
  return null;
}

function panelWidthProblems(expected: Expected): string[] {
  const problems: string[] = [];
  const panels = { rail: find(RAIL), main: need('main') };
  let edge = -Infinity;
  for (const [name, el] of Object.entries(panels)) {
    if (!el) continue;
    const { left, right, width } = el.getBoundingClientRect();
    if (left < edge - SLACK) problems.push(`the ${name} overlaps the panel before it`);
    edge = right;
    const least = name === 'rail' ? MIN.rail * fontScale() : MIN.main;
    if (width < least - SLACK) problems.push(`the ${name} is ${px(width)} wide (want ${least})`);
  }
  return [...problems, ...problem('the rail', railWidth(panels.rail, expected.rail))];
}

function railWidth(panel: HTMLElement | null, want: number | undefined): string | null {
  const width = panel?.getBoundingClientRect().width ?? 0;
  if (want === undefined || Math.abs(width - want) <= SLACK) return null;
  return `${px(width)} wide (want its ${want})`;
}

function sidewaysProblems({ scrolls = false }: Expected): string[] {
  const last = need('main');
  const scroller = sidewaysScroller();
  if (!scrolls)
    return [
      ...problem('the last panel', sticksOut(last, WINDOW())),
      ...(scroller ? ['the area under the header scrolls sideways'] : []),
    ];
  if (!scroller) return ['the area under the header does not scroll sideways'];
  const header = need('header');
  const { left } = header.getBoundingClientRect();
  scroller.scrollLeft = scroller.scrollWidth;
  const problems = [
    ...problem('scrolled to the end, the last panel', sticksOut(last, WINDOW())),
    ...(header.getBoundingClientRect().left === left
      ? []
      : ['the session header scrolls with the panels']),
  ];
  scroller.scrollLeft = 0;
  return problems;
}

function switchProblems({ full = false }: Expected): string[] {
  const group = find(SWITCH);
  if (full) return shown(group) ? ['the Comments | Diagram switch shows in the code view'] : [];
  if (!shown(group)) return ['the Comments | Diagram switch is missing'];
  const main = need('main').getBoundingClientRect();
  return findAll('button', group).flatMap((b) =>
    problem(`switch "${nameOf(b)}"`, sticksOut(b, main) ?? coveredBy(b)),
  );
}

function mainProblems({ map: want, list = false }: Expected): string[] {
  const main = need('main').getBoundingClientRect();
  const map = find(MAP);
  const code = find(CODE);
  const drafts = find(DRAFTS);
  const problems: string[] = [];
  if (shown(map) !== (want !== 'hidden'))
    problems.push(`the map is ${shown(map) ? 'shown' : 'hidden'}`);
  if (shown(drafts) !== list)
    problems.push(`the drafts list is ${shown(drafts) ? 'shown' : 'hidden'}`);
  if (shown(drafts) && drafts.getBoundingClientRect().width < main.width - SLACK)
    problems.push('the drafts list does not fill the main area');
  if (code) {
    const pane = code.getBoundingClientRect();
    const out = sticksOut(code, main);
    if (out !== null) problems.push(`the code pane is ${out} of the main area`);
    if (pane.width < MIN.code - SLACK)
      problems.push(`the code pane is ${px(pane.width)} wide (want ${MIN.code})`);
    if (want === 'hidden' && pane.width < main.width - SLACK)
      problems.push('the code pane does not fill the main area');
  }
  if (map && shown(map)) {
    const { left, right, width } = map.getBoundingClientRect();
    if (width < MIN.map - SLACK) problems.push(`the map is ${px(width)} wide (want ${MIN.map})`);
    if (code && right > code.getBoundingClientRect().left + SLACK)
      problems.push('the map and the code overlap');
    // On its own the whole map is framed; beside the code, at least one box of it.
    const boxes = findAll(MAP_NODES);
    const framed = boxes.filter((n) => sticksOut(n, { left, right }) === null).length;
    const centred = boxes.some((n) => {
      const box = n.getBoundingClientRect();
      const x = box.left + box.width / 2;
      return x > left && x < right;
    });
    if (want === 'alone' ? framed < boxes.length && !pannable(map, boxes) : !centred)
      problems.push(`the map is not framed (${framed} of ${boxes.length} boxes in view)`);
  }
  return problems;
}

function pannable(map: HTMLElement, boxes: HTMLElement[]): boolean {
  const view = need('.diagram-flow', map).getBoundingClientRect();
  const sides = [
    { word: 'to the left', past: (r: DOMRect) => r.left < view.left - SLACK },
    { word: 'to the right', past: (r: DOMRect) => r.right > view.right + SLACK },
  ];
  return sides.every(
    ({ word, past }) =>
      boxes.every((b) => !past(b.getBoundingClientRect())) ||
      shown(find(`button[aria-label="Show more of the map ${word}"]`, map)),
  );
}

// Each open panel can be resized: its handle is on its inner edge and takes the pointer. Code that
// covers the map has nothing to resize against, so no handle.
function handleProblems({ map }: Expected): string[] {
  const edges = [
    { handle: 'Resize agents and files', panel: RAIL, side: 'right', wanted: true },
    { handle: 'Resize code view', panel: CODE, side: 'left', wanted: map === 'beside' },
  ] as const;
  const scroller = sidewaysScroller();
  const problems = edges.flatMap(({ handle, panel: selector, side, wanted }) => {
    const el = find(`[role=separator][aria-label="${handle}"]`);
    const panel = wanted ? find(selector) : null;
    return problem(`"${handle}"`, handleTrouble(el, panel, side));
  });
  if (scroller) scroller.scrollLeft = 0; // bringing a handle into view may have moved it
  return problems;
}

// `panel` is null when there should be no handle.
function handleTrouble(
  el: HTMLElement | null,
  panel: HTMLElement | null,
  side: 'left' | 'right',
): string | null {
  if (!panel) return shown(el) ? 'shown with nothing to resize' : null;
  if (!shown(el)) return 'missing';
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const { left, width } = el.getBoundingClientRect();
  const off = left + width / 2 - panel.getBoundingClientRect()[side];
  return Math.abs(off) > SLACK ? `${px(off)} off the panel's edge` : coveredBy(el);
}

const MIN_NAME = 120;

const endCoveredBy = (el: HTMLElement): string | null =>
  coveredBy(el, 2 * (el.getBoundingClientRect().width - 2 * SLACK));

function tabCut(tab: HTMLElement, tabs: HTMLElement): string | null {
  tab.scrollIntoView({ block: 'nearest', inline: 'start' });
  if (tabs.clientWidth < MIN_NAME) return `in ${px(tabs.clientWidth)}`;
  if (tab.offsetWidth > tabs.clientWidth)
    return `${px(tab.offsetWidth)} wide in a ${px(tabs.clientWidth)} strip`;
  return endCoveredBy(tab);
}

function codeBarProblems({
  code: open = false,
  full = false,
  scrolls = false,
}: Expected): string[] {
  const pane = find(CODE);
  if (!pane) return open ? ['the code is not open'] : [];
  const box = pane.getBoundingClientRect();
  const controls = findAll('button:not([role=tab]), select, [role=tablist]', pane).filter(
    (el) => shown(el) && !el.closest('[role=tabpanel]'),
  );
  const problems = controls.flatMap((c) =>
    problem(`code bar "${nameOf(c).slice(0, 40)}"`, sticksOut(c, box) ?? coveredBy(c)),
  );
  if (!find('select[aria-label="Show GitHub comments"]', pane))
    problems.push('the code bar has no GitHub comments dropdown');

  // The open file can be read: its title or (full screen) the picker's own text.
  const title = (pane.getAttribute('aria-label') ?? '').replace('Code of ', '');
  const name = full ? 'select[aria-label="Changed file"]' : `[title="${CSS.escape(title)}"]`;
  const readable = need(name, pane);
  const { width } = readable.getBoundingClientRect();
  if (width < MIN_NAME && (full || readable.scrollWidth > readable.clientWidth))
    problems.push(`the open file's name has ${px(width)} (want ${MIN_NAME})`);

  const scroller = scrolls ? sidewaysScroller() : null;
  const tabs = find('[role=tablist]', pane);
  if (!tabs) return problems;
  for (const tab of findAll('[role=tab]', tabs)) {
    problems.push(...problem(`code tab "${nameOf(tab)}"`, tabCut(tab, tabs)));
  }
  tabs.scrollLeft = 0;
  if (scroller) scroller.scrollLeft = 0; // bringing a tab into view may have moved it
  return problems;
}

// A box that the reader can scroll (a code block), or that ends its text with an ellipsis: what is
// wider there isn't lost.
const handlesWide = (box: Element): boolean => {
  const { overflowX, textOverflow } = getComputedStyle(box);
  return ['auto', 'scroll'].includes(overflowX) || textOverflow === 'ellipsis';
};

const mayBeWider = (node: Node, card: HTMLElement): boolean => {
  for (let p = node.parentElement; p && p !== card; p = p.parentElement)
    if (
      handlesWide(p) ||
      p.classList.contains('monaco-editor') ||
      p.classList.contains('react-flow')
    )
      return true;
  return false;
};

// The first text in `box`, a card or a box in it, that is drawn past the sides of `box`.
function textPast(box: HTMLElement, card: HTMLElement): string | undefined {
  const { left, right } = box.getBoundingClientRect();
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    range.selectNodeContents(text);
    const past = [...range.getClientRects()].some(
      (r) => r.left < left - SLACK || r.right > right + SLACK,
    );
    if (past && !mayBeWider(text, card)) return text.textContent ?? '';
  }
  return undefined;
}

// What of a card's content is cut off at its side: by the card's own edge, or by a box in it that
// hides what doesn't fit (a long body before "Show more").
function cutOff(card: HTMLElement): string | undefined {
  const inside = findAll('*', card).filter((el) => shown(el) && !mayBeWider(el, card));
  const edge = card.getBoundingClientRect();
  const cut = inside.find((el) => sticksOut(el, edge) !== null);
  if (cut) return nameOf(cut);
  const hiding = inside.filter((el) => getComputedStyle(el).overflowX === 'hidden');
  return [card, ...hiding].map((box) => textPast(box, card)).find((text) => text !== undefined);
}

function oneCardProblems(card: HTMLElement, panel: HTMLElement, name: string): string[] {
  const out = sticksOut(card, panel.getBoundingClientRect()) ?? sticksOut(card, WINDOW());
  const cut = cutOff(card);
  const covered = findAll('button, [role=button]', card).flatMap((b) => {
    b.scrollIntoView({ block: 'center', inline: 'nearest' });
    return problem(`${name} "${nameOf(b)}"`, coveredBy(b));
  });
  return [
    ...problem(name, out),
    ...problem(`${name}'s actions`, spreadOut(card)),
    ...(cut === undefined ? [] : [`${name} cuts off "${cut.slice(0, 40)}"`]),
    ...covered,
    ...linkProblems(card, name),
  ];
}

const ACTION_GAP = 24;

function spreadOut(card: HTMLElement): string | null {
  const boxes = findAll('.review-card-actions button', card)
    .filter(shown)
    .map((b) => b.getBoundingClientRect())
    .toSorted((a, b) => (a.top === b.top ? a.left - b.left : a.top - b.top));
  const gaps = boxes.slice(1).map((b, i) => {
    const before = boxes[i];
    return before && Math.abs(b.top - before.top) < SLACK ? b.left - before.right : 0;
  });
  const widest = Math.max(0, ...gaps);
  return widest > ACTION_GAP ? `${px(widest)} apart` : null;
}

function cardProblems({ scrolls = false }: Expected): string[] {
  const panel = find(DRAFTS);
  if (!shown(panel)) return [];
  const scroller = scrolls ? sidewaysScroller() : null;
  if (scroller) scroller.scrollLeft = scroller.scrollWidth;
  const problems = findAll(CARDS).flatMap((card, i) =>
    oneCardProblems(card, panel, `draft card ${i + 1}`),
  );
  need('h2', panel).scrollIntoView({ block: 'end', inline: 'nearest' }); // back to the top
  if (scroller) scroller.scrollLeft = 0;
  return problems;
}

const MIN_ROWS_SHOWN = 8;

function expandedProblems({ expanded = false }: Expected): string[] {
  const code = find(EXPANDED);
  if (!expanded) return shown(code) ? ['a draft is expanded'] : [];
  if (!shown(code)) return ['no draft shows its code'];
  const opened = findAll(CARDS).filter(isOpen).length;
  if (opened !== 1) return [`${opened} drafts are open (want 1)`];
  const card = code.closest<HTMLElement>('[data-draft-id]');
  if (!card) return ['the expanded code is not in a draft card'];
  const row = need('.draft-expansion-row', card);
  row.scrollIntoView({ block: 'start' });
  const lines = findAll('.view-line', code);
  const modified = lines.filter((l) => !l.closest('.editor.original'));
  const lineHeight = lines[0]?.getBoundingClientRect().height ?? 0;
  const box = find('.code-editor', code)?.getBoundingClientRect();
  const editor = box?.height ?? 0;
  const open = findAll('button', card).find((b) => b.textContent.trim() === 'Open full file');
  return [
    ...problem('the expanded code', sticksOut(code, card.getBoundingClientRect())),
    ...(lines.length === 0 ? ['the expanded code has no lines drawn'] : []),
    ...(lineHeight > 0 && editor < MIN_ROWS_SHOWN * lineHeight - SLACK
      ? [`the expanded code is ${px(editor)} tall (want ${MIN_ROWS_SHOWN} lines)`]
      : []),
    ...(open ? problem('"Open full file"', coveredBy(open)) : ['"Open full file" is missing']),
    ...linesInView(modified, row),
    ...(box && box.top - code.getBoundingClientRect().top > STRIP
      ? [`the expanded code starts ${px(box.top - code.getBoundingClientRect().top)} under its top`]
      : []),
    ...(box ? halfLines(modified, box) : []),
  ];
}

const STRIP = 4;

function linesInView(lines: HTMLElement[], row: HTMLElement): string[] {
  const top = row.getBoundingClientRect().bottom - SLACK;
  const bottom = need('.session-drafts-footer').getBoundingClientRect().top + SLACK;
  const seen = lines.filter((l) => {
    const r = l.getBoundingClientRect();
    return r.top >= top && r.bottom <= bottom;
  }).length;
  return seen < MIN_ROWS_SHOWN
    ? [`only ${seen} lines of the expanded code show above the footer (want ${MIN_ROWS_SHOWN})`]
    : [];
}

function halfLines(lines: HTMLElement[], box: DOMRect): string[] {
  const cut = lines
    .map((l) => l.getBoundingClientRect())
    .find((r) => r.top < box.bottom - SLACK && r.bottom > box.bottom + SLACK);
  return cut
    ? [`the expanded code cuts its last line, ${px(box.bottom - cut.top)} of it shown`]
    : [];
}

function draftsWidthProblems(): string[] {
  const panel = find(DRAFTS);
  if (!shown(panel)) return [];
  const body = need('.session-drafts-body', panel);
  const room = body.clientWidth - padding(body);
  const start = body.getBoundingClientRect().left + body.clientLeft;
  const end = start + body.clientWidth;
  const footer = find('.session-drafts-footer', panel);
  const count = findAll('p', body).find((p) => p.textContent.includes('drafts will be'));
  return [
    ...findAll(CARDS)
      .filter((card) => shown(card) && !card.matches(FOLLOW_UP_DRAFTS))
      .flatMap((card, i) => [
        ...fillsBody(`draft card ${i + 1}`, card, { start, end, room }),
        ...problem(`draft card ${i + 1}'s text`, proseWidth(card)),
      ]),
    ...findAll(THREADS)
      .filter(shown)
      .flatMap((card, i) => fillsBody(`thread card ${i + 1}`, card, { start, end, room })),
    ...followUpWidthProblems(),
    ...fillsRoom('the count line', count, room),
    ...fillsRoom('the tab bar', find('[role=tablist]', body), room),
    ...(footer
      ? fillsRoom('the footer row', find(POST_ROW), footer.clientWidth - padding(footer))
      : []),
  ];
}

function fillsBody(
  name: string,
  card: HTMLElement,
  { start, end, room }: { start: number; end: number; room: number },
): string[] {
  const { left, right, width } = card.getBoundingClientRect();
  const off = (left - start - (end - right)) / 2;
  return [
    ...(Math.abs(width - room) > SLACK ? [`${name} is ${px(width)} wide (want ${px(room)})`] : []),
    ...(Math.abs(off) > SLACK ? [`${name} sits ${px(off)} off-centre`] : []),
  ];
}

function followUpWidthProblems(): string[] {
  return findAll(THREADS)
    .filter(shown)
    .flatMap((thread) => {
      const room = thread.clientWidth - padding(thread);
      return findAll(FOLLOW_UP_DRAFTS, thread).flatMap((card, i) => {
        const name = `follow-up draft ${i + 1}`;
        const { width } = card.getBoundingClientRect();
        return [
          ...(Math.abs(width - room) > SLACK
            ? [`${name} is ${px(width)} wide (want ${px(room)})`]
            : []),
          ...problem(name, sticksOut(card, thread.getBoundingClientRect())),
        ];
      });
    });
}

function fillsRoom(name: string, el: HTMLElement | null | undefined, room: number): string[] {
  if (!el || !shown(el)) return [];
  const { width } = el.getBoundingClientRect();
  return Math.abs(width - room) > SLACK ? [`${name} is ${px(width)} wide (want ${px(room)})`] : [];
}

const isOpen = (card: HTMLElement) =>
  find(EXPANDED, card) !== null || find('.draft-diagram', card) !== null;

function openCardProblems(): string[] {
  return findAll(CARDS).flatMap((card, i) => {
    const view = find(':scope > .draft-code, :scope > .draft-diagram', card);
    if (!view) return [];
    const name = `draft card ${i + 1}`;
    const reference = `its ${view.matches('.draft-code') ? 'code' : 'diagram'} view`;
    return findAll(':scope > *', card)
      .filter(shown)
      .flatMap((child) =>
        edgeProblems(
          `${name}'s ${[child.localName, ...child.classList].join('.')}`,
          child,
          view,
          reference,
        ),
      );
  });
}

const PROSE_CH = 100;

function proseWidth(card: HTMLElement): string | null {
  const text = find('.review-body .markdown', card);
  if (!text) return null;
  const room = need('.review-body', card).getBoundingClientRect().width;
  const want = Math.min(chWidth(text, PROSE_CH), room);
  const { width } = text.getBoundingClientRect();
  return Math.abs(width - want) > SLACK ? `${px(width)} wide (want ${px(want)})` : null;
}

function chWidth(el: HTMLElement, ch: number): number {
  const probe = document.createElement('div');
  probe.style.cssText = `position: absolute; visibility: hidden; width: ${ch}ch`;
  el.append(probe);
  const { width } = probe.getBoundingClientRect();
  probe.remove();
  return width;
}

const padding = (el: HTMLElement) => {
  const { paddingLeft, paddingRight } = getComputedStyle(el);
  return pixels(paddingLeft) + pixels(paddingRight);
};

function nameCut(row: HTMLElement, name: string): boolean {
  const walker = document.createTreeWalker(need('.file-path', row), NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const at = (text.textContent ?? '').lastIndexOf(name);
    if (at === -1) continue;
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + name.length);
    const drawn = range.getBoundingClientRect();
    for (let box = text.parentElement; box && box !== row; box = box.parentElement) {
      if (getComputedStyle(box).overflowX === 'visible') continue;
      const edge = box.getBoundingClientRect();
      if (drawn.left < edge.left - SLACK || drawn.right > edge.right + SLACK) return true;
    }
    return false;
  }
  return true;
}

function fileNameProblems(rail: HTMLElement): string[] {
  const rows = findAll('ul[aria-label="Changed files"] button', rail);
  const nameTop = (row: HTMLElement) =>
    need('.file-name', row).getBoundingClientRect().top - row.getBoundingClientRect().top;
  const tops = rows.map(nameTop);
  return rows.flatMap((row, i) => {
    const path = need('.file-path', row);
    const shownText = findAll('.file-folder, .file-name', path)
      .map((el) => el.textContent)
      .join('');
    const newPath = row.title.split(' → ').at(-1) ?? '';
    const stray = shownText.split('…').filter((piece) => !newPath.includes(piece));
    const name = newPath.split('/').at(-1) ?? '';
    return [
      path.scrollWidth > path.clientWidth + SLACK
        ? `the path of ${row.title} overflows its row`
        : null,
      stray.length > 0 ? `the path of ${row.title} shows "${shownText}"` : null,
      find('.file-folder', row) !== null && nameCut(row, name)
        ? `the rail cuts off the file name of ${row.title} while its folder shows`
        : null,
      Math.abs((tops[i] ?? 0) - (tops[0] ?? 0)) > SLACK
        ? `the file name of ${row.title} sits ${px((tops[0] ?? 0) - (tops[i] ?? 0))} off its row`
        : null,
    ].filter((p) => p !== null);
  });
}

function editorProblems(): string[] {
  const diffs = findAll('.monaco-diff-editor').length;
  const plain = findAll('.monaco-editor').filter((e) => !e.closest('.monaco-diff-editor')).length;
  return diffs + plain > 1 ? [`${diffs + plain} editors are mounted`] : [];
}

function wrapProblems(): string[] {
  return findAll('.monaco-editor .editor-scrollable')
    .filter((view) => shown(view) && !view.closest('.editor.original'))
    .map((view) => {
      const { right } = view.getBoundingClientRect();
      const edge = right - (find('.scrollbar.vertical', view)?.offsetWidth ?? 0);
      const range = document.createRange();
      return findAll('.view-line', view).find((line) => {
        range.selectNodeContents(line);
        return range.getBoundingClientRect().right > edge + SLACK;
      });
    })
    .filter((cut) => cut !== undefined)
    .map((cut) => `the code cuts off "${cut.textContent.trim().slice(0, 40)}"`);
}

const PROGRESS_FOX = 40;

function progressProblems({ progress = false }: Expected): string[] {
  const status = find(`${PROGRESS} > [role=status]`);
  if (!shown(status)) return progress ? ['the status line is missing'] : [];
  if (!progress) return ['the status line is shown'];
  const fox = need(`${PROGRESS} svg`).getBoundingClientRect();
  const list = need(`${PROGRESS} > ul[aria-label="Agents at work"]`);
  const { left, right } = list.getBoundingClientRect();
  const off = (fox.left + fox.right - left - right) / 2;
  return [
    ...(fox.height < PROGRESS_FOX ? [`the progress fox is ${px(fox.height)} tall`] : []),
    ...(Math.abs(off) > SLACK ? [`the progress fox sits ${px(off)} off-centre`] : []),
    ...(fox.bottom > status.getBoundingClientRect().top + SLACK
      ? ['the progress fox overlaps the status line']
      : []),
    ...(status.scrollWidth > status.clientWidth + SLACK ? ['the status line overflows'] : []),
    ...edgeProblems('the status line', status, list, "the column's"),
  ];
}

function finishedProblems({ finished, progress = false }: Expected): string[] {
  const line = find(FINISHED);
  const wanted = finished ?? !progress;
  if (!shown(line)) return wanted && shown(find(POST_ROW)) ? ['the finished line is missing'] : [];
  if (!wanted) return ['the finished line is shown'];
  return edgeProblems('the finished line', line, need(POST_ROW), "the column's");
}

function edgeProblems(name: string, el: HTMLElement, box: HTMLElement, boxName: string): string[] {
  const own = el.getBoundingClientRect();
  const edges = box.getBoundingClientRect();
  return [
    { side: 'left', off: own.left - edges.left },
    { side: 'right', off: own.right - edges.right },
  ]
    .filter(({ off }) => Math.abs(off) > SLACK)
    .map(({ side, off }) => `${name}'s ${side} edge is ${px(off)} off ${boxName}`);
}

function marginProblems({ full = false, linked = false }: Expected): string[] {
  if (!full) return [];
  const margin = need(MARGIN);
  const target = find(`${CODE} .rb-link-target`);
  const marked = linked && !shown(target) ? ['the line the link led to is not marked'] : [];
  const cards = findAll('[data-draft-id]', margin);
  if (cards.length === 0)
    return linked ? marked : [...marked, 'the margin beside the code has no cards'];
  const box = margin.getBoundingClientRect();
  const above = cards.flatMap((card, i) => problem(`margin card ${i + 1}`, aboveTop(card, box)));
  const current = find('.review-card.current', margin);
  const low = current ? lineOf(current) - box.top : 0;
  if (low > HIGH * box.height)
    above.push(`the current draft's line is ${px(low)} down the code view (want its top third)`);
  const problems = cards.flatMap((card, i) =>
    oneCardProblems(card, margin, `margin card ${i + 1}`),
  );
  margin.scrollTop = 0;
  return [...marked, ...above, ...problems];
}

const HIGH = 1 / 3;

const lineOf = (card: HTMLElement) =>
  card.getBoundingClientRect().top + pixels(card.style.getPropertyValue('--dy'));

function aboveTop(card: HTMLElement, margin: DOMRect): string | null {
  const { top } = card.getBoundingClientRect();
  const line = lineOf(card);
  if (line < margin.top || line > margin.bottom || top >= margin.top - SLACK) return null;
  return `${px(margin.top - top)} above the top of the code view`;
}

// The first or last character of the text beside a link; null when there is none.
function charBox(node: Node | null, at: 'first' | 'last'): DOMRect | null {
  if (!(node instanceof Text) || node.length === 0) return null;
  const start = at === 'first' ? 0 : node.length - 1;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + 1);
  return range.getBoundingClientRect();
}

// Whether a piece of a link is on the line of the character beside it, and one line high.
const flows = (text: DOMRect | null, piece: DOMRect | undefined): boolean =>
  text === null ||
  piece === undefined ||
  (text.top < piece.bottom && piece.top < text.bottom && piece.height < 2 * text.height);

// A file link in a sentence starts on the line of the bracket before it and ends on the line of
// the bracket after it.
function linkProblems(card: HTMLElement, name: string): string[] {
  const blocks = findAll('p [role=button], p button', card).filter((link) => {
    const pieces = [...link.getClientRects()];
    return !(
      flows(charBox(link.previousSibling, 'last'), pieces.at(0)) &&
      flows(charBox(link.nextSibling, 'first'), pieces.at(-1))
    );
  });
  return blocks.map(() => `${name}: a file link is a block of its own in its sentence`);
}

function mapBarProblems(): string[] {
  const map = find(MAP);
  if (!shown(map)) return [];
  return ['Reset layout', 'Regenerate map'].flatMap((name) => {
    const button = findAll('button', map).find((b) => b.textContent.trim() === name);
    return problem(`"${name}"`, button ? mapButtonTrouble(button, map) : 'missing');
  });
}

function mapButtonTrouble(button: HTMLElement, map: HTMLElement): string | null {
  const text = document.createRange();
  text.selectNodeContents(button);
  const lines = new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size;
  if (lines > 1) return `on ${lines} lines`;
  return sticksOut(button, map.getBoundingClientRect()) ?? coveredBy(button);
}

function drawerProblems(): string[] {
  const details = need('section[aria-label="Security details"]').offsetParent;
  if (!details) return ['the agent drawer is not shown'];
  const off = details.getBoundingClientRect().left - need(RAIL).getBoundingClientRect().right;
  return Math.abs(off) > SLACK ? [`the agent drawer starts ${px(off)} off the rail's edge`] : [];
}

function ligatureProblems(): string[] {
  const joined = [...document.querySelectorAll<HTMLElement>('code, pre, kbd, samp, textarea')].find(
    (el) => getComputedStyle(el).fontVariantLigatures !== 'none',
  );
  return joined === undefined
    ? []
    : [`"${joined.textContent.slice(0, 40)}" lets the font join "===" into one sign`];
}

const wraps = (el: Element) =>
  el.getBoundingClientRect().height > 1.5 * pixels(getComputedStyle(el).lineHeight);

const LARGE_TEXT = 1.25;
const fontScale = () =>
  Number(getComputedStyle(document.documentElement).getPropertyValue('--font-scale'));
const largeText = () => fontScale() >= LARGE_TEXT;

const atLargestMapText = (canvas: HTMLElement) =>
  Number(need('.diagram-flow', canvas).style.getPropertyValue('--far')) >= MAX_TEXT_SCALE;
const nameOnHover = (label: Element) =>
  label.closest('.diagram-node')?.getAttribute('title')?.startsWith(label.textContent) ?? false;

const overlap = (a: DOMRect, b: DOMRect) =>
  a.left < b.right - SLACK &&
  b.left < a.right - SLACK &&
  a.top < b.bottom - SLACK &&
  b.top < a.bottom - SLACK;

function diagramProblems(): string[] {
  return findAll('.diagram-canvas')
    .filter(shown)
    .flatMap((canvas) => {
      const legend = need('ul[aria-label="Legend"]', canvas);
      const keys = [...legend.children].slice(0, -1);
      const flow = need('.diagram-flow', canvas).getBoundingClientRect();
      const labels = findAll('.react-flow__edge-textwrapper', canvas).map((l) => ({
        text: l.textContent,
        box: l.getBoundingClientRect(),
        onTop: l.closest('.focus-out, .focus-in') !== null,
      }));
      const cards = findAll('.react-flow__node-component', canvas).map((c) =>
        c.getBoundingClientRect(),
      );
      return [
        ...keys.filter(wraps).map((k) => `the legend's "${k.textContent.trim()}" wraps`),
        ...(legend.getBoundingClientRect().top < flow.bottom - SLACK
          ? ['the legend covers the map']
          : []),
        ...findAll('.diagram-lane-label, .diagram-node .card-label', canvas)
          .filter((el) => !largeText() && el.scrollHeight > el.clientHeight + SLACK)
          .filter((el) => !(atLargestMapText(canvas) && nameOnHover(el)))
          .map((el) => `the map cuts off "${el.textContent}"`),
        ...labels.flatMap((a, i) =>
          labels
            .slice(i + 1)
            .filter((b) => overlap(a.box, b.box))
            .map((b) => `the link labels "${a.text}" and "${b.text}" overlap`),
        ),
        ...labels
          .filter((l) => !l.onTop && cards.some((c) => overlap(l.box, c)))
          .map((l) => `the link label "${l.text}" runs under a box`),
        ...moreOfMapProblems(canvas),
        ...linkLabelRuleProblems(canvas),
      ];
    });
}

export function pageProblems(): string[] {
  const main = need('main');
  const { left, right } = main.getBoundingClientRect();
  const gap = document.documentElement.clientWidth - right;
  return [
    ...(Math.abs(left - gap) > SLACK
      ? [`the page is not centred (${px(left)} left of it, ${px(gap)} right)`]
      : []),
    ...(shown(find('.brand', main)) ? [] : ['the page has no brand mark']),
    ...findAll('ul.card-grid', main).filter(shown).flatMap(lopsided),
    ...findAll('.session-card .badge', main)
      .filter((b) => b.offsetWidth > (b.closest('button')?.offsetWidth ?? 0) / 2)
      .map((b) => `the open session's "${b.textContent}" stretches across its card`),
    ...gearProblems(main),
  ];
}

const GEAR_ALIGN = 4;
const BANNER = '.update-banner';

function bannerProblems(gear: DOMRect): string[] {
  const banner = find(BANNER);
  if (!shown(banner)) return [];
  const box = banner.getBoundingClientRect();
  const style = getComputedStyle(banner);
  const text = new DOMRect(
    box.left + pixels(style.paddingLeft),
    box.top,
    box.width - pixels(style.paddingLeft) - pixels(style.paddingRight),
    box.height,
  );
  return overlap(gear, text) ? ["the settings gear sits over the update banner's text"] : [];
}
const middle = (r: DOMRect) => (r.top + r.bottom) / 2;

function gearProblems(main: HTMLElement): string[] {
  const gear = need('.settings-gear').getBoundingClientRect();
  const page = main.getBoundingClientRect();
  const innerRight = page.right - pixels(getComputedStyle(main).paddingRight);
  const brand = need('.home-brand', main).getBoundingClientRect();
  const windowRight = document.documentElement.clientWidth;
  const covered = findAll('button, a, input, select, textarea, summary', main)
    .filter(shown)
    .filter((c) => overlap(gear, c.getBoundingClientRect()));
  return [
    ...(gear.left < -SLACK || gear.top < -SLACK || gear.right > windowRight + SLACK
      ? ['the settings gear is outside the window']
      : []),
    ...(gear.right > page.right + SLACK || gear.right < innerRight - SLACK
      ? [
          `the settings gear ends ${px(gear.right)} from the left, not at the page's right edge (${px(innerRight)} to ${px(page.right)})`,
        ]
      : []),
    ...bannerProblems(gear),
    ...(!shown(find(BANNER)) && Math.abs(middle(gear) - middle(brand)) > GEAR_ALIGN
      ? [
          `the settings gear's middle is ${px(Math.abs(middle(gear) - middle(brand)))} off the brand line's`,
        ]
      : []),
    ...covered.map((c) => `the settings gear covers "${nameOf(c)}"`),
  ];
}

function lopsided(grid: HTMLElement): string[] {
  const page = need('main').getBoundingClientRect();
  const { left, right } = grid.getBoundingClientRect();
  const before = left - page.left;
  const after = page.right - right;
  return Math.abs(before - after) > SLACK
    ? [
        `the "${grid.getAttribute('aria-label') ?? 'card'}" grid sits ${px(before)} from the page's left and ${px(after)} from its right`,
      ]
    : [];
}

const MIN_MAP_TEXT = 9;
const FIT_FLOOR = 0.45;
const MAP_TEXT =
  '.diagram-lane-label, .diagram-group-label, .diagram-node .card-label, .diagram-node .card-sub, .diagram-summary-label, .diagram-summary-sub, .finding-badges .badge, .react-flow__edge-text';
const MAP_NAMES = '.diagram-node .card-label, .diagram-summary-label, .diagram-group-label';
const MAP_DETAILS = '.diagram-node .card-sub, .diagram-summary-sub, .finding-badges .badge';

const zoomOf = (canvas: HTMLElement) =>
  Number(need('.diagram-flow', canvas).style.getPropertyValue('--zoom') || '1');

const drawnSize = (el: Element, zoom: number) => {
  const style = getComputedStyle(el);
  const scale = style.scale === 'none' ? 1 : Number(style.scale);
  return pixels(style.fontSize) * scale * zoom;
};

const inside = (inner: DOMRect, outer: DOMRect) =>
  inner.top >= outer.top - SLACK &&
  inner.bottom <= outer.bottom + SLACK &&
  inner.left >= outer.left - SLACK &&
  inner.right <= outer.right + SLACK;

const sizesOf = (selector: string, canvas: HTMLElement) => [
  ...new Set(
    findAll(selector, canvas)
      .filter(shown)
      .map((el) => getComputedStyle(el).fontSize),
  ),
];

function typeScaleProblems(canvas: HTMLElement): string[] {
  return [
    ['names', sizesOf(MAP_NAMES, canvas)] as const,
    ['details and counts', sizesOf(MAP_DETAILS, canvas)] as const,
  ]
    .filter(([, sizes]) => sizes.length > 1)
    .map(([what, sizes]) => `the map's box ${what} come in ${sizes.join(', ')}`);
}

const cutShort = (el: HTMLElement) =>
  el.scrollWidth > el.clientWidth + SLACK || el.scrollHeight > el.clientHeight + SLACK;

function diagramTextProblems(): string[] {
  return findAll('.diagram-canvas')
    .filter(shown)
    .flatMap((canvas) => {
      const zoom = zoomOf(canvas);
      if (zoom < FIT_FLOOR - 0.01) return [];
      const small = findAll(MAP_TEXT, canvas)
        .filter(shown)
        .filter((el) => drawnSize(el, zoom) < MIN_MAP_TEXT)
        .map((el) => `"${el.textContent}" on the map is drawn ${drawnSize(el, zoom).toFixed(1)}px`);
      const spilled = findAll('.diagram-node .card-body, .diagram-summary', canvas).flatMap(
        (box) => {
          const r = box.getBoundingClientRect();
          return [...box.children]
            .filter((c) => c.getClientRects().length > 0 && !inside(c.getBoundingClientRect(), r))
            .map(
              (c) => `the map box "${box.textContent.slice(0, 30)}" cuts off "${c.textContent}"`,
            );
        },
      );
      const cut = findAll(
        '.diagram-summary-label, .diagram-summary-sub, .diagram-node .card-sub',
        canvas,
      )
        .filter(shown)
        .filter((el) => !largeText() && cutShort(el))
        .map((el) => `the map cuts off "${el.textContent}"`);
      return [
        ...small,
        ...spilled,
        ...cut,
        ...typeScaleProblems(canvas),
        ...groupLabelProblems(canvas),
      ];
    });
}

function groupLabelProblems(canvas: HTMLElement): string[] {
  const groups = findAll('.diagram-group', canvas).map((g) => g.getBoundingClientRect());
  return findAll('.diagram-group-label', canvas)
    .filter(shown)
    .flatMap((label) => {
      const r = label.getBoundingClientRect();
      const node = label.closest<HTMLElement>('.react-flow__node');
      const under = node !== null && Number(getComputedStyle(node).zIndex) < 0;
      const onBorder = groups.some(
        (g) =>
          (r.left < g.right &&
            g.left < r.right &&
            r.top < g.top + SLACK &&
            r.bottom > g.top - SLACK) ||
          (r.top < g.bottom &&
            g.top < r.bottom &&
            r.left < g.left + SLACK &&
            r.right > g.left - SLACK),
      );
      return [
        ...(under ? [`the group label "${label.textContent}" is drawn under the links`] : []),
        ...(onBorder ? [`the group label "${label.textContent}" sits on a group's border`] : []),
      ];
    });
}

function moreOfMapProblems(canvas: HTMLElement): string[] {
  return findAll('.diagram-more', canvas)
    .filter(shown)
    .filter((more) => {
      const fill = getComputedStyle(more).backgroundColor;
      return fill.startsWith('rgba') && Number(fill.slice(0, -1).split(',').at(-1)) < 1;
    })
    .map((more) => `"${nameOf(need('button', more))}" lies over the map, not in a gutter`);
}

function linkLabelRuleProblems(canvas: HTMLElement): string[] {
  const rules = findAll('.diagram-lane.separated', canvas).map(
    (l) => l.getBoundingClientRect().left,
  );
  return findAll('.react-flow__edge-textwrapper', canvas)
    .filter((l) => l.closest('.focus-out, .focus-in') === null)
    .filter((l) => {
      const r = l.getBoundingClientRect();
      return rules.some((x) => r.left < x - SLACK && r.right > x + SLACK);
    })
    .map((l) => `the link label "${l.textContent}" sits on a lane's separator`);
}

function draftDiagramProblems(): string[] {
  return findAll('.draft-diagram .diagram-canvas')
    .filter(shown)
    .map(draftDiagramProblem)
    .filter((p) => p !== null);
}

function draftDiagramProblem(canvas: HTMLElement): string | null {
  const flow = need('.diagram-flow', canvas).getBoundingClientRect();
  const lanes = findAll('.react-flow__node-lane', canvas).map((l) => l.getBoundingClientRect());
  if (lanes.length === 0) return 'the map under the draft has no lanes';
  const left = Math.min(...lanes.map((l) => l.left));
  const right = Math.max(...lanes.map((l) => l.right));
  const top = Math.min(...lanes.map((l) => l.top));
  const bottom = Math.max(...lanes.map((l) => l.bottom));
  const zoom = zoomOf(canvas);
  if (zoom < FIT_FLOOR - 0.01)
    return `the map under the draft is drawn at zoom ${zoom.toFixed(2)}, under the readable ${FIT_FLOOR}`;
  if (right - left > flow.width || bottom - top > flow.height)
    return zoom > FIT_FLOOR + 0.01 ? 'the map under the draft runs past its panel' : null;
  const sideGap = left - flow.left - (flow.right - right);
  if (Math.abs(sideGap) > 2 * SLACK)
    return `the map under the draft sits ${px(sideGap / 2)} off-centre`;
  const band = flow.height - (bottom - top) - 2 * MAP_PAD;
  return band > MAP_BAND && flow.height > MIN_DRAFT_MAP + SLACK
    ? `the map under the draft leaves ${px(band)} empty above and below it`
    : null;
}

const MAP_PAD = 32;
const MAP_BAND = 16;
const MIN_DRAFT_MAP = 200;

const looksPlain = (el: Element) => {
  const style = getComputedStyle(el);
  return style.borderTopStyle === 'none' || style.borderTopColor === 'rgba(0, 0, 0, 0)';
};

function buttonLookProblems(): string[] {
  const top = find('.session-views .segmented > button');
  const topSize = top ? getComputedStyle(top).fontSize : null;
  return [
    ...findAll('.diagram-note button, .diagram-group-collapse')
      .filter(shown)
      .filter(looksPlain)
      .map((b) => `"${nameOf(b)}" looks like plain text, not a button`),
    ...findAll('.diagram-group-collapse')
      .filter(shown)
      .filter((b) => b.textContent.trim() !== '' || !b.querySelector('svg'))
      .map((b) => `"${nameOf(b)}" shows "${b.textContent.trim()}" instead of an icon`),
    ...findAll('.draft-expansion > button')
      .filter(shown)
      .filter((b) => topSize !== null && getComputedStyle(b).fontSize !== topSize)
      .map(
        (b) =>
          `the draft's "${b.textContent}" switch is ${getComputedStyle(b).fontSize}, the top switch ${topSize ?? ''}`,
      ),
  ];
}
