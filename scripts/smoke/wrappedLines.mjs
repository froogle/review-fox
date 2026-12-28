import { openSmokePage, sleep } from './browser.mjs';

const SETTLE_MS = 500;

const page = await openSmokePage('wrappedLines');
await page.resize(1200, 900);
await page.open('theme=navy');
const ready = await page.waitFor('!!window.smokeReady?.()');
await sleep(SETTLE_MS);
const problems = ready
  ? await page.evaluate('window.smokeWrappedLines()')
  : ['the five editors did not all show their drafts'];
await page.report('views', [...problems, ...page.takeErrors().map((e) => `console: ${e}`)]);
await page.finish();
