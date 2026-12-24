import { openSmokePage, sleep } from './browser.mjs';

const FILE = 'src/checkout/summary.ts';
const CODE = 'section[aria-label^="Code of "]';
const HEAD = `${CODE} .editor.modified`;

const page = await openSmokePage('commentBox');

const lineAt = (n, where = 'text') =>
  page.evaluate(`(() => {
    const number = [...document.querySelectorAll('${HEAD} .line-numbers')]
      .find((l) => l.textContent.trim() === '${n}');
    if (!number) return null;
    const row = number.getBoundingClientRect();
    const text = document.querySelector('${HEAD} .view-lines').getBoundingClientRect();
    const x = '${where}' === 'gutter' ? row.left + row.width / 2 : text.left + 40;
    return { x, y: row.top + row.height / 2 };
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

async function dragFromLine22(to, where = 'text') {
  const start = await lineAt(22, where);
  const end = typeof to === 'number' ? await lineAt(to, where) : await to();
  if (!start || !end) return { problems: [`line 22 or the drag's end is not on screen`] };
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

const boxName = `document.querySelector('.comment-form-label')?.firstChild?.textContent ?? null`;
const bubbleShown = `(() => {
  const bubble = document.querySelector('.explain-actions')?.getBoundingClientRect();
  return !!bubble && bubble.width * bubble.height > 0;
})()`;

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

  for (const where of ['text', 'gutter']) {
    await openFile(theme);
    const firstDrag = await dragFromLine22(24, where);
    await page.waitFor(boxName);
    const dragged = await page.evaluate(boxName);
    await page.report(`${theme}-first-drag-in-${where}`, [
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
  }

  await openFile(theme);
  const outDrag = await dragFromLine22(belowEditor);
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

  await openFile(theme);
  const SHIFT = 8;
  const problems = [...(await click(20)), ...(await click(22, SHIFT))];
  await page.waitFor(boxName);
  const named = await page.evaluate(boxName);
  const bubbleBefore = await page.evaluate(bubbleShown);
  await page.report(`${theme}-box-open`, [
    ...problems,
    ...(named === `New draft on ${FILE}:20–22`
      ? []
      : [`the box is named ${JSON.stringify(named)}, not "New draft on ${FILE}:20–22"`]),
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
}

await page.finish();
