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

await page.finish();
