import { openSmokePage, sleep } from './browser.mjs';

const ROW = '[role=group][aria-label="Show under the draft"]';

const page = await openSmokePage('draftChat');

const openCode = `(() => {
  const button = [...document.querySelectorAll('${ROW}')][0]
    ?.querySelector('button');
  button?.click();
  return !!button;
})()`;

const rowShown = `(() => {
  const row = document.querySelector('${ROW}');
  if (!row) return null;
  return [...row.querySelectorAll('button')].map((b) => b.textContent.trim());
})()`;

for (const theme of ['navy', 'paper']) {
  page.takeErrors();
  await page.resize(1280, 800);
  await page.open(`theme=${theme}`);
  const buttons = await page.waitFor(rowShown);
  const clicked = await page.evaluate(openCode);
  await sleep(500);
  await page.report(
    `${theme}-draft-expansion`,
    [
      ...(buttons ? [] : ['no draft card shows the Code | Diagram row']),
      ...(clicked ? [] : ['the first draft card has no Code button']),
      ...page.takeErrors().map((e) => `console: ${e}`),
    ],
    buttons?.join(' | '),
  );
}

const CARD = 'Name the constant';

const card = `[...document.querySelectorAll('[aria-label="Draft queue"] li')].find((li) =>
  li.querySelector('h3')?.textContent.trim() === '${CARD}')`;

const list = `(() => {
  for (let e = ${card}?.parentElement; e; e = e.parentElement) {
    const { overflowY } = getComputedStyle(e);
    if (e.scrollHeight > e.clientHeight && /auto|scroll/.test(overflowY)) return e;
  }
  return document.scrollingElement;
})()`;

const cutOffAtTop = `(() => {
  const c = ${card};
  const l = ${list};
  l.scrollTop += c.getBoundingClientRect().top - l.getBoundingClientRect().top + 24;
  return !!c;
})()`;

const where = `(() => ({
  top: Math.round(${card}.getBoundingClientRect().top),
  scrollTop: Math.round(${list}.scrollTop),
}))()`;

const toggleChat = `[...${card}.querySelectorAll('${ROW} button')]
  .find((b) => b.textContent.trim() === 'Chat')?.click()`;

const chatShown = `!!document.querySelector('[aria-label="Chat about ${CARD}"]')`;

const ask = `(() => {
  const box = document.querySelector('[aria-label="Ask about ${CARD}"]');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
    .set.call(box, 'Could line 20 reuse the first lookup?');
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.form.requestSubmit();
})()`;

const answered = `!!document.querySelector('[aria-label="Chat about ${CARD}"] strong')`;

const moved = (label, from, to) =>
  from.top === to.top && from.scrollTop === to.scrollTop
    ? []
    : [
        `${label}: card top ${from.top} → ${to.top}, list scrollTop ${from.scrollTop} → ${to.scrollTop}`,
      ];

for (const theme of ['navy', 'paper']) {
  page.takeErrors();
  await page.resize(1280, 560);
  await page.open(`theme=${theme}`);
  await page.waitFor(rowShown);
  await page.evaluate(cutOffAtTop);
  await sleep(300);
  const before = await page.evaluate(where);

  await page.evaluate(toggleChat);
  const opened = await page.waitFor(chatShown);
  await page.evaluate(ask);
  const gotAnswer = await page.waitFor(answered);
  await sleep(600);
  const afterAnswer = await page.evaluate(where);
  await page.report(
    `${theme}-draft-chat`,
    [
      ...(opened ? [] : ['Chat did not open the thread under the card']),
      ...(gotAnswer ? [] : ['the answer never showed']),
      ...moved('after the answer', before, afterAnswer),
      ...page.takeErrors().map((e) => `console: ${e}`),
    ],
    `card top ${before.top}, list scrollTop ${before.scrollTop}`,
  );

  await page.evaluate(toggleChat);
  await sleep(600);
  const afterClose = await page.evaluate(where);
  await page.report(`${theme}-draft-chat-closed`, [
    ...((await page.evaluate(chatShown)) ? ['Chat again did not close the thread'] : []),
    ...moved('after closing', before, afterClose),
    ...page.takeErrors().map((e) => `console: ${e}`),
  ]);
}

await page.finish();
