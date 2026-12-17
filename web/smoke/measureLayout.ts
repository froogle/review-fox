// Measures the session view as drawn, for scripts/smoke/layout.mjs: each thing a reviewer would
// see as broken (a control outside its pane or covered, a card cut off, panels overlapping) is
// one line of the result.

export interface Expected {
  list?: boolean; // the drafts list fills the main area (#78)
  code?: boolean; // the code is open
  full?: boolean; // ... in the full-screen code view
  map: 'alone' | 'beside' | 'hidden'; // alone in the main area, beside the code, or not shown
  rail?: number; // the rail's drawn width, when the case is about it
  scrolls?: boolean; // the window is under the minimum: the area under the header scrolls
  drawer?: boolean; // an agent's details are open
  expanded?: boolean; // a draft in the list is expanded, with its code under it (#80)
}

const SLACK = 1; // px: borders and rounding
const MIN = { rail: 200, main: 480, map: 240, code: 360 };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const find = (selector: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(selector);
const findAll = (selector: string, root: ParentNode = document) => [
  ...root.querySelectorAll<HTMLElement>(selector),
];
const need = (selector: string, root: ParentNode = document): HTMLElement => {
  const el = find(selector, root);
  if (!el) throw new Error(`the page has no ${selector}`);
  return el;
};
const shown = (el: HTMLElement | null): el is HTMLElement =>
  el !== null && el.getClientRects().length > 0;
const nameOf = (el: HTMLElement) =>
  el.getAttribute('aria-label') ?? (el.textContent.trim() || el.title);

const RAIL = 'nav[aria-label="Session"]';
const DRAFTS = 'section[aria-label="Drafts"]';
const SWITCH = '[role=group][aria-label="Show"]';
const MAP = 'section[aria-label="System diagram"]';
const MAP_NODES = `${MAP} button[aria-label^="Open "]`;
const CODE = 'section[aria-label^="Code of "]';
const MARGIN = 'aside[aria-label="Drafts beside the code"]';
const CARDS = `${DRAFTS} [data-draft-id]`;
const EXPANDED = 'section[aria-label="Code under the draft"]';

// Until the drafts and the agents are drawn.
export async function waitForSession(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (find(CARDS) && find('article[aria-label="Security"]')) {
      await wait(500);
      return;
    }
    await wait(100);
  }
  throw new Error('the session view did not load');
}

// Clicks the control with this name (its label, text or tooltip; a draft card by its title), then
// waits for the map or the code to load and for the slide in or out and the map's own reframing to
// finish.
export async function press(name: string): Promise<void> {
  const controls = findAll('button, [aria-label], .review-card-title');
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
  if (shown(find(MAP))) await wait(500); // the map frames itself
}

export function layoutProblems(expected: Expected): string[] {
  const panels = [
    ...headerProblems(),
    ...panelWidthProblems(expected),
    ...sidewaysProblems(expected),
    ...handleProblems(expected),
  ];
  // The agent drawer lies over the main area, so what it shows isn't measured.
  if (expected.drawer === true) return [...panels, ...drawerProblems()];
  return [
    ...panels,
    ...switchProblems(expected),
    ...mainProblems(expected),
    ...codeBarProblems(expected),
    ...cardProblems(expected),
    ...expandedProblems(expected),
    ...editorProblems(),
    ...marginProblems(expected),
    ...mapBarProblems(),
  ];
}

// "<what> is <why>", when there is something wrong with it.
const problem = (what: string, why: string | null): string[] =>
  why === null ? [] : [`${what} is ${why}`];

const px = (n: number) => `${Math.round(n)}px`;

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

function headerProblems(): string[] {
  const header = need('header');
  return [
    ...problem('the session header', sticksOut(header, WINDOW())),
    ...findAll('button', header).flatMap((b) =>
      problem(`header "${nameOf(b)}"`, sticksOut(b, WINDOW()) ?? coveredBy(b)),
    ),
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

// The rail and the main area each as wide as they must be, side by side.
function panelWidthProblems(expected: Expected): string[] {
  const problems: string[] = [];
  const panels = { rail: find(RAIL), main: need('main') };
  let edge = -Infinity;
  for (const [name, el] of Object.entries(panels)) {
    if (!el) continue;
    const { left, right, width } = el.getBoundingClientRect();
    if (left < edge - SLACK) problems.push(`the ${name} overlaps the panel before it`);
    edge = right;
    const least = MIN[name === 'rail' ? 'rail' : 'main'];
    if (width < least - SLACK) problems.push(`the ${name} is ${px(width)} wide (want ${least})`);
  }
  return [...problems, ...problem('the rail', railWidth(panels.rail, expected.rail))];
}

function railWidth(panel: HTMLElement | null, want: number | undefined): string | null {
  const width = panel?.getBoundingClientRect().width ?? 0;
  if (want === undefined || Math.abs(width - want) <= SLACK) return null;
  return `${px(width)} wide (want its ${want})`;
}

// The panels end inside the window or, under the minimum width, can be scrolled to their end.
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

// The Comments | Diagram switch sits over the main area, unless the code view covers it.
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
    if (want === 'alone' ? framed < boxes.length : !centred)
      problems.push(`the map is not framed (${framed} of ${boxes.length} boxes in view)`);
  }
  return problems;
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

const MIN_NAME = 120; // px of the title, and of the changed-file picker, that still says something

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
  const tabs = need('[role=tablist]', pane);
  for (const tab of findAll('[role=tab]', tabs)) {
    tab.scrollIntoView({ block: 'nearest', inline: 'start' });
    const room = Math.min(tab.offsetWidth, tabs.clientWidth);
    const why = tabs.clientWidth < MIN_NAME ? `in ${px(tabs.clientWidth)}` : coveredBy(tab, room);
    problems.push(...problem(`code tab "${nameOf(tab)}"`, why));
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

// Whether `node` is in such a box inside the card, or in an editor (an expanded draft's code,
// #80), which scrolls its own text.
const mayBeWider = (node: Node, card: HTMLElement): boolean => {
  for (let p = node.parentElement; p && p !== card; p = p.parentElement)
    if (handlesWide(p) || p.classList.contains('monaco-editor')) return true;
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

// What is wrong with a card in the box (panel or margin) that shows it.
function oneCardProblems(card: HTMLElement, panel: HTMLElement, name: string): string[] {
  const out = sticksOut(card, panel.getBoundingClientRect()) ?? sticksOut(card, WINDOW());
  const cut = cutOff(card);
  const covered = findAll('button, [role=button]', card).flatMap((b) => {
    b.scrollIntoView({ block: 'center', inline: 'nearest' });
    return problem(`${name} "${nameOf(b)}"`, coveredBy(b));
  });
  return [
    ...problem(name, out),
    ...(cut === undefined ? [] : [`${name} cuts off "${cut.slice(0, 40)}"`]),
    ...covered,
    ...linkProblems(card, name),
  ];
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

const MIN_ROWS_SHOWN = 8; // DraftCode's least: fewer would not show the changes around a draft

// The expanded draft's code (#80): drawn under its card, inside it, its bar not covered and at
// least MIN_ROWS_SHOWN lines tall.
function expandedProblems({ expanded = false }: Expected): string[] {
  const code = find(EXPANDED);
  if (!expanded) return shown(code) ? ['a draft is expanded'] : [];
  if (!shown(code)) return ['no draft shows its code'];
  const card = code.closest<HTMLElement>('[data-draft-id]');
  if (!card) return ['the expanded code is not in a draft card'];
  code.scrollIntoView({ block: 'nearest' });
  const lines = findAll('.view-line', code);
  const lineHeight = lines[0]?.getBoundingClientRect().height ?? 0;
  const editor = find('.code-editor', code)?.getBoundingClientRect().height ?? 0;
  return [
    ...problem('the expanded code', sticksOut(code, card.getBoundingClientRect())),
    ...(lines.length === 0 ? ['the expanded code has no lines drawn'] : []),
    ...(lineHeight > 0 && editor < MIN_ROWS_SHOWN * lineHeight - SLACK
      ? [`the expanded code is ${px(editor)} tall (want ${MIN_ROWS_SHOWN} lines)`]
      : []),
    ...findAll('button', find('.draft-code-bar', code) ?? code).flatMap((b) =>
      problem(`expanded code "${nameOf(b)}"`, coveredBy(b)),
    ),
  ];
}

// Only one editor is mounted at a time: editor models are named by file.
function editorProblems(): string[] {
  const diffs = findAll('.monaco-diff-editor').length;
  const plain = findAll('.monaco-editor').filter((e) => !e.closest('.monaco-diff-editor')).length;
  return diffs + plain > 1 ? [`${diffs + plain} editors are mounted`] : [];
}

// The full-screen code view's cards beside the code.
function marginProblems({ full = false }: Expected): string[] {
  if (!full) return [];
  const margin = need(MARGIN);
  const cards = findAll('[data-draft-id]', margin);
  if (cards.length === 0) return ['the margin beside the code has no cards'];
  // Measured first: checking a card's buttons scrolls them into view.
  const box = margin.getBoundingClientRect();
  const above = cards.flatMap((card, i) => problem(`margin card ${i + 1}`, aboveTop(card, box)));
  const problems = cards.flatMap((card, i) =>
    oneCardProblems(card, margin, `margin card ${i + 1}`),
  );
  margin.scrollTop = 0; // only the check scrolls it: the cards follow the code
  return [...above, ...problems];
}

// How far a card whose line is shown starts above the top of the code view (#80: earlier drafts
// on the current one's lines pushed up out of sight); null when it doesn't. `--dy` is where the
// card's line is, relative to the card.
function aboveTop(card: HTMLElement, margin: DOMRect): string | null {
  const { top } = card.getBoundingClientRect();
  const line = top + Number(card.style.getPropertyValue('--dy').replace('px', ''));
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
