import { sleep } from './browser.mjs';

const CODE = 'section[aria-label^="Code of "]';
const FILE = 'packages/storefront/app/components/checkout/delivery_options_summary.ts';
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');

const boxOf = (label) => `[...document.querySelectorAll('textarea')].find(
  (t) => t.getAttribute('aria-label') === ${JSON.stringify(label)} ||
    t.labels?.[0]?.textContent.startsWith(${JSON.stringify(label)}))`;

async function typeInto(page, label, text) {
  await page.waitFor(`!!${boxOf(label)}`);
  await page.evaluate(`${boxOf(label)}.focus()`);
  await page.send('Input.insertText', { text });
  await sleep(300);
}

async function empty(page, label) {
  await page.evaluate(`${boxOf(label)}.focus()`);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', commands: ['selectAll'] });
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
  });
  await sleep(300);
}

async function boxProblems(page, label, typed, { scrolls }) {
  const box = await page.evaluate(`(() => {
    const box = ${boxOf(label)};
    if (!box) return null;
    return {
      height: box.getBoundingClientRect().height,
      min: parseFloat(getComputedStyle(box).minHeight),
      cap: innerHeight * 0.6,
      text: box.value,
      scrolls: box.scrollHeight > box.clientHeight + 1,
    };
  })()`);
  if (box === null) return [`${label} is missing`];
  const problems = [];
  const typedLines = box.text.split('\n').length;
  if (typedLines !== typed) problems.push(`${label} holds ${typedLines} lines, not ${typed}`);
  if (box.height <= box.min + 1)
    problems.push(`${label} is ${Math.round(box.height)}px, not taller than its minimum`);
  if (box.height > box.cap + 1)
    problems.push(`${label} is ${Math.round(box.height)}px, over 60vh (${Math.round(box.cap)}px)`);
  if (!scrolls && box.scrolls) problems.push(`${label} scrolls inside`);
  return problems;
}

async function hitProblems(page, name) {
  const hit = await page.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(name)});
    if (!button) return false;
    button.scrollIntoView({ block: 'nearest' });
    const r = button.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return at !== null && button.contains(at);
  })()`);
  return hit ? [] : [`${name} is not hit-testable`];
}

async function clickCodeLine(page) {
  const at = await page.evaluate(`(() => {
    const line = [...document.querySelectorAll('${CODE} .editor.modified .view-line')].find((l) =>
      /^export.const.ZONE_/.test(l.textContent));
    if (!line) return null;
    const r = line.getBoundingClientRect();
    return { x: r.left + 30, y: r.top + r.height / 2 };
  })()`);
  if (at === null) return;
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  await sleep(500);
}

export async function checkGrowingBoxes(page) {
  page.takeErrors();
  await page.resize(1280, 800);
  await page.open('toanswer');
  await page.waitFor('!!window.smokeLayout');
  await page.evaluate(
    `window.smokeLayout(${JSON.stringify([FILE])}, { code: true, full: true, map: 'hidden' })`,
  );
  await clickCodeLine(page);
  await typeInto(page, 'New draft on', lines(40));
  const draft = [
    ...(await boxProblems(page, 'New draft on', 40, { scrolls: true })),
    ...(await hitProblems(page, 'Add draft')),
  ];
  await page.report('1280-new-draft-grows', draft);
  await empty(page, 'New draft on');

  await page.open('toanswer');
  await page.waitFor('!!window.smokeLayout');
  await page.evaluate(`window.smokeLayout([], { list: true, map: 'hidden' })`);
  await page.evaluate(
    `[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Follow-ups')).click()`,
  );
  await typeInto(page, 'Your reply', lines(15));
  const reply = [
    ...(await boxProblems(page, 'Your reply', 15, { scrolls: false })),
    ...(await hitProblems(page, 'Comment')),
  ];
  await empty(page, 'Your reply');
  await page.report('1280-reply-grows', [
    ...reply,
    ...page.takeErrors().map((e) => `console: ${e}`),
  ]);
}
