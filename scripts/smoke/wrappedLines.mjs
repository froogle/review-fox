import { openSmokePage, sleep } from './browser.mjs';

const SETTLE_MS = 500;
const SAMPLE_MS = 100;
const SAMPLES = 10;

async function wrapSettleProblems() {
  const firstSeen = new Map();
  for (let i = 0; i < SAMPLES; i++) {
    const problems = await page.evaluate('window.smokeWraps()');
    for (const p of problems) if (!firstSeen.has(p)) firstSeen.set(p, i * SAMPLE_MS);
    await sleep(SAMPLE_MS);
  }
  return [...firstSeen].map(([p, ms]) => `${p}, first seen ${ms} ms after ready`);
}

const page = await openSmokePage('wrappedLines');
await page.resize(1200, 900);
await page.open('theme=navy');
const ready = await page.waitFor('!!window.smokeReady?.()');
const settle = ready ? await wrapSettleProblems() : [];
await page.report('settle', settle);
await sleep(SETTLE_MS);
const problems = ready
  ? await page.evaluate('window.smokeWrappedLines()')
  : ['the five editors did not all show their drafts'];
await page.report('views', [...problems, ...page.takeErrors().map((e) => `console: ${e}`)]);
const threadScroll = ready
  ? await page.evaluate('window.smokeThreadScroll()')
  : ['the five editors did not all show their drafts'];
await page.report('thread-scroll', [
  ...threadScroll,
  ...page.takeErrors().map((e) => `console: ${e}`),
]);
const selectedRow = ready
  ? await page.evaluate('window.smokeSelectedRow()')
  : ['the five editors did not all show their drafts'];
await page.report('selected-row', [
  ...selectedRow,
  ...page.takeErrors().map((e) => `console: ${e}`),
]);
if (ready) await page.evaluate('window.smokeClearSelectedRow()');
await page.finish();
