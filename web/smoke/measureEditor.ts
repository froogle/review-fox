import { type Expected, layoutProblems } from './measureLayout';

export type Place = 'list' | 'margin';
export type Fill = 'any' | 'fits' | 'scrolls';

const DRAFTS = 'section[aria-label="Drafts"]';
const MARGIN = 'aside[aria-label="Drafts beside the code"]';
const SLACK = 1;
const MIN_LINES = 4;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const px = (n: number) => `${Math.round(n)}px`;

async function waitFor<T>(get: () => T | null | undefined, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const found = get();
    if (found !== null && found !== undefined) return found;
    await wait(100);
  }
  throw new Error(`${what} did not show`);
}

const buttonIn = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent.trim()) === name,
  );

async function openEditor(id: number, place: Place): Promise<HTMLElement> {
  const card = `[data-draft-id="${id}"]`;
  const inList = await waitFor(() => document.querySelector(`${DRAFTS} ${card}`), `draft ${id}`);
  if (place === 'margin') {
    const open = await waitFor(() => buttonIn(inList, 'Open in code view'), `draft ${id}'s code`);
    open.click();
  }
  const root = place === 'list' ? DRAFTS : MARGIN;
  const edit = await waitFor(() => {
    const shown = document.querySelector(`${root} ${card}`);
    return shown && buttonIn(shown, 'Edit');
  }, `draft ${id}'s Edit`);
  edit.click();
  const editor = await waitFor(
    () => document.querySelector<HTMLElement>(`${root} ${card} .draft-editor`),
    `draft ${id}'s editor`,
  );
  await wait(500);
  return editor;
}

async function scrollEditorToTop(editor: HTMLElement, place: Place): Promise<void> {
  if (place === 'list') {
    editor.scrollIntoView({ block: 'start' });
    return;
  }
  const margin = document.querySelector(MARGIN);
  if (!margin) throw new Error('the code view has no margin');
  const deltaY = editor.getBoundingClientRect().top - margin.getBoundingClientRect().top;
  margin.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }));
  await wait(500);
}

function boxProblems(box: HTMLTextAreaElement, fill: Fill): string[] {
  const name = `"${box.getAttribute('aria-label') ?? 'a box'}"`;
  const least = MIN_LINES * Number(getComputedStyle(box).lineHeight.replace('px', ''));
  const scrolls = box.scrollHeight > box.clientHeight + SLACK;
  const problems = [];
  if (box.offsetHeight + SLACK < least)
    problems.push(`${name} is ${px(box.offsetHeight)} tall, under ${MIN_LINES} lines`);
  if (fill === 'fits' && scrolls)
    problems.push(`${name} scrolls: ${px(box.scrollHeight)} of text in ${px(box.clientHeight)}`);
  if (fill === 'scrolls' && !scrolls)
    problems.push(`${name} is not capped: all ${px(box.scrollHeight)} of its text shows`);
  return problems;
}

function reachable(button: HTMLElement | undefined, name: string): string[] {
  if (!button) return [`the editor has no ${name}`];
  const r = button.getBoundingClientRect();
  if (r.bottom > window.innerHeight + SLACK)
    return [`${name} is ${px(r.bottom - window.innerHeight)} below the window`];
  if (r.top < 0 || r.left < 0 || r.right > window.innerWidth + SLACK)
    return [`${name} is outside the window`];
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return button.contains(hit) ? [] : [`${name} is covered`];
}

async function editorProblems(editor: HTMLElement, place: Place, fill: Fill): Promise<string[]> {
  await scrollEditorToTop(editor, place);
  const boxes = [...editor.querySelectorAll<HTMLTextAreaElement>('textarea')];
  const fonts = new Set(boxes.map((b) => getComputedStyle(b).fontFamily));
  return [
    ...(boxes.length === 2 ? [] : [`the editor has ${boxes.length} boxes, not 2`]),
    ...(fonts.size > 1 ? ['the fix box has another font than the comment box'] : []),
    ...boxes.flatMap((b) => boxProblems(b, fill)),
    ...reachable(buttonIn(editor, 'Save'), 'Save'),
    ...reachable(buttonIn(editor, 'Cancel'), 'Cancel'),
  ];
}

declare global {
  interface Window {
    smokeEditor?: (id: number, place: Place, fill: Fill, expected: Expected) => Promise<string[]>;
  }
}

Object.assign(window, {
  smokeEditor: async (id: number, place: Place, fill: Fill, expected: Expected) => {
    try {
      const editor = await openEditor(id, place);
      const cards = layoutProblems(expected);
      return [...cards, ...(await editorProblems(editor, place, fill))];
    } catch (e) {
      return [String(e)];
    }
  },
});
