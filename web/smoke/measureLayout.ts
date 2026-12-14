// Measures the session view as drawn, for scripts/smokeLayout.mjs: each thing a reviewer would
// see as broken (a control outside its pane or covered, a card cut off, panels overlapping) is
// one line of the result.

export interface Expected {
  code?: boolean; // the code is open
  full?: boolean; // ... in the full-screen code view
  map: 'alone' | 'beside' | 'hidden'; // alone in the main area, beside the code, or under it
  rail?: number; // the rail's drawn width, when the case is about it
  drafts?: number;
  scrolls?: boolean; // the window is under the minimum: the area under the header scrolls
  drawer?: boolean; // an agent's details are open
}

const SLACK = 1; // px: borders and rounding
const MIN = { rail: 200, main: 480, drafts: 260, map: 240, code: 360 };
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
const DRAFTS = 'aside[aria-label="Drafts"]';
const MAP = 'section[aria-label="System diagram"]';
const MAP_NODES = `${MAP} button[aria-label^="Open "]`;
const CODE = 'section[aria-label^="Code of "]';
const CARDS = `${DRAFTS} [data-draft-id]`;

// Until the map, the drafts and the agents are drawn.
export async function waitForSession(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (find(MAP_NODES) && find(CARDS) && find('article[aria-label="Security"]')) {
      await wait(500); // the map frames itself
      return;
    }
    await wait(100);
  }
  throw new Error('the session view did not load');
}

// Clicks the control with this name (its label, text or tooltip), then waits for the code to load
// and for the slide in or out and the map's own reframing to finish.
export async function press(name: string): Promise<void> {
  const controls = findAll('button, [aria-label]');
  const control =
    controls.find((el) => el.getAttribute('aria-label') === name) ??
    controls.find((el) => el.textContent.trim() === name || el.title === name);
  if (!control) throw new Error(`no control named ${name}`);
  control.click();
  await wait(1000);
  for (let i = 0; i < 100 && find(CODE) && !find(`${CODE} .view-line`); i++) await wait(100);
}

export function layoutProblems(expected: Expected): string[] {
  const panels = [...headerProblems(), ...panelProblems(expected), ...handleProblems()];
  // The agent drawer lies over the main area and the drafts, so what they show isn't measured.
  if (expected.drawer === true) return [...panels, ...drawerProblems()];
  return [
    ...panels,
    ...mainProblems(expected),
    ...codeBarProblems(expected),
    ...cardProblems(expected),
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

function panelProblems({ scrolls = false, ...expected }: Expected): string[] {
  const problems: string[] = [];
  const panels = { rail: find(RAIL), main: need('main'), drafts: find(DRAFTS) };
  let edge = -Infinity;
  for (const [name, el] of Object.entries(panels)) {
    if (!el) continue;
    const { left, right, width } = el.getBoundingClientRect();
    if (left < edge - SLACK) problems.push(`the ${name} overlaps the panel before it`);
    edge = right;
    const least = MIN[name === 'rail' || name === 'drafts' ? name : 'main'];
    if (width < least - SLACK) problems.push(`the ${name} is ${px(width)} wide (want ${least})`);
  }
  for (const name of ['rail', 'drafts'] as const) {
    const want = expected[name];
    const width = panels[name]?.getBoundingClientRect().width ?? 0;
    if (want !== undefined && Math.abs(width - want) > SLACK)
      problems.push(`the ${name} is ${px(width)} wide (want its ${want})`);
  }
  const scroller = sidewaysScroller();
  if (!scrolls) {
    if (edge > window.innerWidth + SLACK)
      problems.push(`the panels end ${px(edge - window.innerWidth)} past the window`);
    if (scroller) problems.push('the area under the header scrolls sideways');
  } else if (scroller) {
    const header = need('header').getBoundingClientRect();
    scroller.scrollLeft = scroller.scrollWidth;
    const out = sticksOut(panels.drafts ?? panels.main, WINDOW());
    if (out !== null) problems.push(`scrolled to the end, the last panel is ${out}`);
    if (need('header').getBoundingClientRect().left !== header.left)
      problems.push('the session header scrolls with the panels');
    scroller.scrollLeft = 0;
  } else problems.push('the area under the header does not scroll sideways');
  return problems;
}

function mainProblems({ map: want }: Expected): string[] {
  const main = need('main').getBoundingClientRect();
  const map = need(MAP);
  const code = find(CODE);
  const problems: string[] = [];
  if (shown(map) !== (want !== 'hidden'))
    problems.push(`the map is ${shown(map) ? 'shown' : 'hidden'}`);
  if (code) {
    const pane = code.getBoundingClientRect();
    const out = sticksOut(code, main);
    if (out !== null) problems.push(`the code pane is ${out} of the main area`);
    if (pane.width < MIN.code - SLACK)
      problems.push(`the code pane is ${px(pane.width)} wide (want ${MIN.code})`);
    if (want === 'hidden' && pane.width < main.width - SLACK)
      problems.push('the code pane does not fill the main area');
  }
  if (shown(map)) {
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

function handleProblems(): string[] {
  const edges = [
    { handle: 'Resize agents and files', panel: RAIL, side: 'right' },
    { handle: 'Resize drafts', panel: DRAFTS, side: 'left' },
    { handle: 'Resize code view', panel: CODE, side: 'left' },
  ] as const;
  return edges.flatMap(({ handle, panel, side }) => {
    const el = find(`[role=separator][aria-label="${handle}"]`);
    const box = shown(el) ? el.getBoundingClientRect() : null;
    const edge = find(panel)?.getBoundingClientRect()[side] ?? 0;
    const off = box ? box.left + box.width / 2 - edge : 0;
    return problem(`"${handle}"`, Math.abs(off) > SLACK ? `${px(off)} off the panel's edge` : null);
  });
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

// Scrolls sideways boxes of their own (a code block) inside a card may hold wider content.
const inOwnScroller = (el: HTMLElement, card: HTMLElement): boolean => {
  for (let p = el.parentElement; p && p !== card; p = p.parentElement)
    if (getComputedStyle(p).overflowX !== 'visible') return true;
  return false;
};

function cardProblems({ scrolls = false }: Expected): string[] {
  const panel = find(DRAFTS);
  if (!panel) return [];
  const scroller = scrolls ? sidewaysScroller() : null;
  if (scroller) scroller.scrollLeft = scroller.scrollWidth;
  const problems = findAll(CARDS).flatMap((card, i) => {
    const name = `draft card ${i + 1}`;
    const box = card.getBoundingClientRect();
    const out = sticksOut(card, panel.getBoundingClientRect()) ?? sticksOut(card, WINDOW());
    const cut = findAll('*', card).find(
      (el) => shown(el) && !inOwnScroller(el, card) && sticksOut(el, box) !== null,
    );
    const covered = findAll('button, [role=button]', card).flatMap((b) => {
      b.scrollIntoView({ block: 'center', inline: 'nearest' });
      return problem(`${name} "${nameOf(b)}"`, coveredBy(b));
    });
    return [
      ...problem(name, out),
      ...(cut ? [`${name} cuts off "${nameOf(cut).slice(0, 40)}"`] : []),
      ...covered,
      ...linkProblems(card, name),
    ];
  });
  need('h2', panel).scrollIntoView({ block: 'end', inline: 'nearest' }); // back to the top
  if (scroller) scroller.scrollLeft = 0;
  return problems;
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
  const map = need(MAP);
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
