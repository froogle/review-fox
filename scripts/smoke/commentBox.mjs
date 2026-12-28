import { openSmokePage, sleep } from './browser.mjs';

const FILE = 'src/checkout/summary.ts';
const CODE = 'section[aria-label^="Code of "]';
const HEAD = `${CODE} .editor.modified`;

const page = await openSmokePage('commentBox');

const lineAt = (n) =>
  page.evaluate(`(() => {
    const number = [...document.querySelectorAll('${HEAD} .line-numbers')]
      .find((l) => l.textContent.trim() === '${n}');
    if (!number) return null;
    const row = number.getBoundingClientRect();
    const text = document.querySelector('${HEAD} .view-lines').getBoundingClientRect();
    return { x: text.left + 40, y: row.top + row.height / 2 };
  })()`);

async function click(n, modifiers = 0) {
  const at = await lineAt(n);
  if (!at) return [`line ${n} is not on screen`];
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', {
      type,
      ...at,
      modifiers,
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: 1,
    });
  await sleep(300);
  return [];
}

const mouse = (type, { x, y }) =>
  page.send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: 'left',
    buttons: type === 'mouseReleased' ? 0 : 1,
    clickCount: 1,
  });

const belowEditor = () =>
  page.evaluate(`(() => {
    const head = document.querySelector('${HEAD}').getBoundingClientRect();
    return { x: head.left + 80, y: head.bottom + 30 };
  })()`);

async function drag(from, to) {
  const start = await lineAt(from);
  const end = typeof to === 'number' ? await lineAt(to) : await to();
  if (!start || !end) return { problems: [`line ${from} or the drag's end is not on screen`] };
  await mouse('mousePressed', start);
  const steps = 6;
  for (let i = 1; i <= steps; i++)
    await mouse('mouseMoved', {
      x: start.x + ((end.x - start.x) * i) / steps,
      y: start.y + ((end.y - start.y) * i) / steps,
    });
  await sleep(300);
  const heldName = await page.evaluate(boxName);
  await mouse('mouseReleased', end);
  await sleep(300);
  return { problems: [], heldName };
}

async function doubleClick(n) {
  const at = await lineAt(n);
  if (!at) return [`line ${n} is not on screen`];
  for (const clickCount of [1, 2])
    for (const type of ['mousePressed', 'mouseReleased'])
      await page.send('Input.dispatchMouseEvent', {
        type,
        ...at,
        button: 'left',
        buttons: type === 'mousePressed' ? 1 : 0,
        clickCount,
      });
  await sleep(300);
  return [];
}

const textUnder = ({ x, y }) =>
  page.evaluate(`!!document.elementFromPoint(${x}, ${y})?.closest('${HEAD} .view-lines')`);
const draftIsCurrent = `!!document.querySelector('${HEAD} .rb-draft-current')`;
const wordSelected = `!!document.querySelector('${HEAD} .selected-text')`;
const boxName = `document.querySelector('.comment-form-label')?.firstChild?.textContent ?? null`;
const bubbleShown = `(() => {
  const bubble = document.querySelector('.explain-actions')?.getBoundingClientRect();
  return !!bubble && bubble.width * bubble.height > 0;
})()`;

const line62AboveBox = `(() => {
  const number = [...document.querySelectorAll('${HEAD} .line-numbers')]
    .find((l) => l.textContent.trim() === '62');
  const box = document.querySelector('${CODE} .code-below');
  if (!number || !box) return false;
  return number.getBoundingClientRect().bottom <= box.getBoundingClientRect().top;
})()`;

const BUBBLE_WIDTH_PX = 120;
const MONACO_ROUNDING_PX = 1;
const line30EndsAtEdge = `(() => {
  const number = [...document.querySelectorAll('${HEAD} .line-numbers')]
    .find((l) => l.textContent.trim() === '30');
  if (!number) return false;
  const row = number.getBoundingClientRect();
  const spans = [...document.querySelectorAll('${HEAD} .view-line span[class*=mtk]')]
    .map((s) => s.getBoundingClientRect())
    .filter((r) => r.top < row.bottom && row.top < r.bottom);
  const end = Math.max(...spans.map((r) => r.right));
  const edge = document.querySelector('${HEAD} .view-lines').parentElement.getBoundingClientRect().right;
  return spans.length > 0 && edge - end < ${BUBBLE_WIDTH_PX};
})()`;
const bubbleCoversCode = `(() => {
  const bubble = document.querySelector('.explain-actions')?.getBoundingClientRect();
  if (!bubble || bubble.width * bubble.height === 0) return null;
  return [...document.querySelectorAll('${HEAD} .view-line span[class*=mtk]')]
    .filter((s) => s.textContent.trim())
    .map((s) => s.getBoundingClientRect())
    .some((t) => t.left < bubble.right - ${MONACO_ROUNDING_PX} && bubble.left + ${MONACO_ROUNDING_PX} < t.right && t.top < bubble.bottom - ${MONACO_ROUNDING_PX} && bubble.top + ${MONACO_ROUNDING_PX} < t.bottom);
})()`;

const rowsBelow = (n) =>
  page.evaluate(`(() => {
    const number = [...document.querySelectorAll('${HEAD} .line-numbers')]
      .find((l) => l.textContent.trim() === '${n}');
    if (!number) return null;
    const row = number.getBoundingClientRect();
    const head = document.querySelector('${HEAD}').getBoundingClientRect();
    return { rows: (head.bottom - row.bottom) / row.height, height: row.height };
  })()`);

async function wheel(deltaY) {
  const head = await page.evaluate(`(() => {
    const r = document.querySelector('${HEAD}').getBoundingClientRect();
    return { x: r.left + 40, y: r.top + r.height / 2 };
  })()`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...head, deltaX: 0, deltaY });
  await sleep(200);
}

async function scrollLineNearBottom(n) {
  for (let i = 0; i < 20 && !(await rowsBelow(n)); i++) await wheel(100);
  const at = await rowsBelow(n);
  if (!at) return [`line ${n} never came on screen`];
  await wheel((2 - at.rows) * at.height);
  const placed = await rowsBelow(n);
  return placed && placed.rows >= 1.5 && placed.rows <= 3
    ? []
    : [`could not scroll line ${n} to about 2 lines from the bottom (${JSON.stringify(placed)})`];
}

const codeOpen = `!!document.querySelector('${CODE}')`;
const ESCAPE = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
async function pressEscape() {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ESCAPE });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ESCAPE });
  await sleep(300);
}

async function openFile(theme) {
  await page.open(`theme=${theme}`);
  await page.waitFor(`!!document.querySelector('ul[aria-label="Changed files"] button')`);
  await page.evaluate(`document.querySelector('ul[aria-label="Changed files"] button').click()`);
  await page.waitFor(`!!document.querySelector('${HEAD} .line-numbers')`);
  await sleep(500);
}

for (const theme of ['navy', 'paper']) {
  page.takeErrors();
  await page.resize(1280, 800);

  await openFile(theme);
  const firstDrag = await drag(22, 24);
  await page.waitFor(boxName);
  const dragged = await page.evaluate(boxName);
  await page.report(`${theme}-first-drag`, [
    ...firstDrag.problems,
    ...(firstDrag.heldName
      ? [`a box ${JSON.stringify(firstDrag.heldName)} opened while the button was still held`]
      : []),
    ...(dragged === `New draft on ${FILE}:22–24`
      ? []
      : [
          `the first drag's box is named ${JSON.stringify(dragged)}, not "New draft on ${FILE}:22–24"`,
        ]),
  ]);

  await openFile(theme);
  const outDrag = await drag(22, belowEditor);
  await page.waitFor(boxName);
  const draggedOut = await page.evaluate(boxName);
  await page.report(`${theme}-drag-out-of-editor`, [
    ...outDrag.problems,
    ...(draggedOut?.startsWith(`New draft on ${FILE}:22–`)
      ? []
      : [
          `a drag from line 22 released below the editor gives a box named ${JSON.stringify(draggedOut)}, not one starting at line 22`,
        ]),
  ]);

  await page.resize(1280, 1100);
  await openFile(theme);
  const onDraft = await doubleClick(41);
  await page.waitFor(boxName);
  const wordName = await page.evaluate(boxName);
  const wordKept = await page.evaluate(wordSelected);
  const wordBubble = await page.evaluate(bubbleShown);
  const wordDraft = await page.evaluate(draftIsCurrent);
  await page.report(`${theme}-word-on-drafted-line`, [
    ...onDraft,
    ...(wordDraft ? [] : ['pressing drafted line 41 no longer makes its draft current']),
    ...(wordName === `New draft on ${FILE}:41`
      ? []
      : [
          `double-clicking a word on drafted line 41 gives a box named ${JSON.stringify(wordName)}, not "New draft on ${FILE}:41"`,
        ]),
    ...(wordKept ? [] : ['the word double-clicked on drafted line 41 is no longer selected']),
    ...(wordBubble ? [] : ['the ? / Comment bubble is not shown for the word on line 41']),
  ]);

  await openFile(theme);
  const picked = await click(41);
  const at41 = await lineAt(41);
  const textOnTop = at41 ? await textUnder(at41) : false;
  const acrossDraft = await drag(40, 41);
  await page.waitFor(boxName);
  const acrossName = await page.evaluate(boxName);
  await page.report(`${theme}-drag-on-drafted-lines`, [
    ...picked,
    ...(textOnTop
      ? []
      : [
          "once line 41's draft is current, a point in its text is not the code text (a decoration is on top)",
        ]),
    ...acrossDraft.problems,
    ...(acrossName === `New draft on ${FILE}:40–41`
      ? []
      : [
          `a drag across drafted lines 40–41 gives a box named ${JSON.stringify(acrossName)}, not "New draft on ${FILE}:40–41"`,
        ]),
  ]);

  await page.resize(1280, 800);
  const SHIFT = 8;
  await openFile(theme);
  const nearBottom = await scrollLineNearBottom(60);
  const pickedLow = nearBottom.length > 0 ? [] : await click(60);
  await page.waitFor(boxName);
  await sleep(300);
  const extended = nearBottom.length > 0 || pickedLow.length > 0 ? [] : await click(62, SHIFT);
  await page.waitFor(boxName);
  const lowName = await page.evaluate(boxName);
  const above = await page.evaluate(line62AboveBox);
  await page.report(`${theme}-box-near-bottom`, [
    ...nearBottom,
    ...pickedLow,
    ...extended,
    ...(lowName === `New draft on ${FILE}:60–62`
      ? []
      : [
          `a Shift-click on line 62 after the box opened gives a box named ${JSON.stringify(lowName)}, not "New draft on ${FILE}:60–62"`,
        ]),
    ...(above ? [] : ["line 62's row is not above the box's top edge"]),
  ]);

  await openFile(theme);
  const edgeReady = await page.evaluate(line30EndsAtEdge);
  const besideLong = [...(await click(29)), ...(await click(30, SHIFT))];
  await page.waitFor(boxName);
  await sleep(300);
  const covers = await page.evaluate(bubbleCoversCode);
  await page.report(`${theme}-bubble-beside-long-line`, [
    ...besideLong,
    ...(edgeReady ? [] : ["line 30 does not end within the bubble's width of the editor edge"]),
    ...(covers === null ? ['the ? / Comment bubble is not shown for lines 29–30'] : []),
    ...(covers ? ['the ? / Comment bubble covers code text for lines 29–30'] : []),
  ]);

  await openFile(theme);
  const problems = [...(await click(20)), ...(await click(22, SHIFT))];
  await page.waitFor(boxName);
  const bubbleBefore = await page.evaluate(bubbleShown);
  await page.report(`${theme}-box-open`, [
    ...problems,
    ...(bubbleBefore ? [] : ['the ? / Comment bubble is not shown while the box is open']),
  ]);

  await page.evaluate(`document.querySelector('.comment-form-label textarea').focus()`);
  await page.send('Input.insertText', { text: 'The rate is read twice here.' });
  await page.evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add draft').click()`,
  );
  await page.waitFor(`!document.querySelector('.comment-form-label')`);
  await sleep(300);
  const after = {
    box: await page.evaluate(`!!document.querySelector('.comment-form-label')`),
    bubble: await page.evaluate(bubbleShown),
  };
  await page.report(`${theme}-draft-added`, [
    ...(after.box ? ['the box is still open after Add draft'] : []),
    ...(after.bubble ? ['the ? / Comment bubble is still shown after Add draft'] : []),
    ...page.takeErrors().map((e) => `console: ${e}`),
  ]);
  if (after.box) break;

  await openFile(theme);
  const selecting = await drag(22, 24);
  await page.waitFor(boxName);
  const selected = await page.evaluate(wordSelected);
  await page.evaluate(`document.querySelector('${HEAD} .native-edit-context').focus()`);
  await pressEscape();
  const firstEsc = {
    selected: await page.evaluate(wordSelected),
    open: await page.evaluate(codeOpen),
  };
  await pressEscape();
  const closed = !(await page.evaluate(codeOpen));
  await page.report(`${theme}-esc-clears-selection-first`, [
    ...selecting.problems,
    ...(selected ? [] : ['the drag over lines 22–24 left no selection']),
    ...(firstEsc.selected ? ['the first Esc did not clear the selection'] : []),
    ...(firstEsc.open
      ? []
      : ['the first Esc closed the code view instead of clearing the selection']),
    ...(closed ? [] : ['the second Esc did not close the code view']),
    ...page.takeErrors().map((e) => `console: ${e}`),
  ]);
}

await page.finish();
