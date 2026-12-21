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

const growingBoxProblems = (page, label, typed, fill, button) =>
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

async function growsAsTyped(page, label, typed, fill, button) {
  await typeInto(page, label, lines(typed));
  return growingBoxProblems(page, label, typed, fill, button);
}

export const growingBoxCases = (file) => [
  {
    name: '1440-new-draft-grows',
    width: 1440,
    query: 'toanswer',
    clicks: [file],
    expect: { code: true, full: true, map: 'hidden' },
    after: async (page) => {
      await clickCodeLine(page);
      return growsAsTyped(page, 'New draft on', 40, 'scrolls', 'Add draft');
    },
    leave: (page) => empty(page, 'New draft on'),
  },
  {
    name: '1280-reply-grows',
    width: 1280,
    query: 'toanswer',
    clicks: [],
    expect: { list: true, map: 'hidden' },
    after: async (page) => {
      await page.evaluate(
        `[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Follow-ups')).click()`,
      );
      return growsAsTyped(page, 'Your reply', 15, 'fits', 'Comment');
    },
    leave: (page) => empty(page, 'Your reply'),
  },
];
