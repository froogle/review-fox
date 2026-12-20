import { sleep } from './browser.mjs';

const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');

const focusBox = (label) => `window.smokeFocusBox(${JSON.stringify(label)})`;

async function typeInto(page, label, text) {
  await page.waitFor(focusBox(label));
  await page.send('Input.insertText', { text });
  await sleep(300);
}

async function empty(page, label) {
  await page.evaluate(focusBox(label));
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', commands: ['selectAll'] });
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
  });
  await sleep(300);
}

const boxProblems = (page, label, typed, fill, button) =>
  page.evaluate(
    `window.smokeGrowingBox(${[label, typed, fill, button].map((a) => JSON.stringify(a)).join(', ')})`,
  );

async function clickCodeLine(page) {
  const at = await page.evaluate('window.smokeCodeLine()');
  if (at === null) throw new Error('the code view shows no head line to select');
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  await sleep(500);
}

async function openSession(page, clicks, expected) {
  page.takeErrors();
  await page.open('toanswer');
  await page.waitFor('!!window.smokeLayout');
  return page.evaluate(
    `window.smokeLayout(${JSON.stringify(clicks)}, ${JSON.stringify(expected)})`,
  );
}

const consoleErrors = (page) => page.takeErrors().map((e) => `console: ${e}`);

export async function checkGrowingBoxes(page, file) {
  await page.resize(1280, 800);
  const draftLayout = await openSession(page, [file], { code: true, full: true, map: 'hidden' });
  await clickCodeLine(page);
  await typeInto(page, 'New draft on', lines(40));
  await page.report('1280-new-draft-grows', [
    ...draftLayout,
    ...(await boxProblems(page, 'New draft on', 40, 'scrolls', 'Add draft')),
    ...consoleErrors(page),
  ]);
  await empty(page, 'New draft on');

  const replyLayout = await openSession(page, [], { list: true, map: 'hidden' });
  await page.evaluate(
    `[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Follow-ups')).click()`,
  );
  await typeInto(page, 'Your reply', lines(15));
  await page.report('1280-reply-grows', [
    ...replyLayout,
    ...(await boxProblems(page, 'Your reply', 15, 'fits', 'Comment')),
    ...consoleErrors(page),
  ]);
  await empty(page, 'Your reply');
}
