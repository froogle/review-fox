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

const boxName = `document.querySelector('.comment-form-label')?.firstChild?.textContent ?? null`;
const bubbleShown = `(() => {
  const bubble = document.querySelector('.explain-actions')?.getBoundingClientRect();
  return !!bubble && bubble.width * bubble.height > 0;
})()`;

for (const theme of ['navy', 'paper']) {
  page.takeErrors();
  await page.resize(1280, 800);
  await page.open(`theme=${theme}`);
  await page.waitFor(`!!document.querySelector('ul[aria-label="Changed files"] button')`);
  await page.evaluate(`document.querySelector('ul[aria-label="Changed files"] button').click()`);
  await page.waitFor(`!!document.querySelector('${HEAD} .line-numbers')`);
  await sleep(500);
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
