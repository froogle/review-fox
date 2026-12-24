import { openSmokePage, sleep } from './browser.mjs';

const CHANGED = 'src/checkout/summary.ts';
const UNCHANGED = 'src/rates/rateTable.ts';
const DRAFT_MAP = "The map's boxes for this file and the boxes linked to them";

const page = await openSmokePage('callSites');

const pinnedSites = `(() => {
  const tip = document.querySelector('.edge-tip.pinned');
  if (!tip) return ['no pinned link tooltip'];
  const sites = [...tip.querySelectorAll('ul[aria-label="Call sites"] button')];
  const r = tip.getBoundingClientRect();
  return [
    sites.length === 2 || sites.length + ' call sites listed, not 2',
    sites.every((b) => {
      const s = b.getBoundingClientRect();
      return b.contains(document.elementFromPoint(s.x + s.width / 2, s.y + s.height / 2));
    }) || 'a call site is covered',
    (r.right <= innerWidth && r.bottom <= innerHeight) || 'the tooltip runs off the screen',
  ].filter((p) => p !== true);
})()`;

async function pinFirstLink() {
  const at = await page.evaluate(`(() => {
    const path = document.querySelector('.react-flow__edge path.react-flow__edge-path');
    const p = path.getPointAtLength(path.getTotalLength() / 2);
    const m = path.getScreenCTM();
    return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
  })()`);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  await page.waitFor(`!!document.querySelector('.edge-tip.pinned')`);
}

async function step(name, problems) {
  await page.report(name, [...problems, ...page.takeErrors().map((e) => `console: ${e}`)]);
}

for (const theme of ['navy', 'sand']) {
  for (const [name, file, line] of [
    ['diff', CHANGED, 'export const line150 = 150;'],
    ['read-only', UNCHANGED, 'export const rate150 = 150;'],
  ]) {
    page.takeErrors();
    await page.resize(1280, 800);
    await page.open(`theme=${theme}`);
    await page.waitFor('!!window.smokePress');
    const opened = await page.evaluate(`window.smokePress('Diagram')`);
    await pinFirstLink();
    await step(`${theme}-pinned-${name}`, [...opened, ...(await page.evaluate(pinnedSites))]);
    await page.evaluate(
      `document.querySelector('.edge-tip button[aria-label^="Open ${file} at line"]')?.click()`,
    );
    await sleep(500);
    await step(
      `${theme}-site-${name}`,
      await page.evaluate(`window.smokeCode(${JSON.stringify(file)}, ${JSON.stringify(line)})`),
    );
  }

  page.takeErrors();
  await page.open(`theme=${theme}`);
  await page.waitFor('!!window.smokePress');
  const shown = await page.evaluate(`window.smokePress(${JSON.stringify(DRAFT_MAP)})`);
  await step(`${theme}-draft-map`, shown);
  const clicked = await page.evaluate(`window.smokePress('Open Rates')`);
  await step(`${theme}-draft-box`, [
    ...clicked,
    ...(await page.evaluate(`window.smokeCode('Rates', 'export const rate1 = 1;')`)),
  ]);
}

await page.finish();
