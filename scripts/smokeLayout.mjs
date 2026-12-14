// Layout smoke check (#5): production-builds web/smoke/layout.html (the real session view on a
// made-up PR) and measures it in headless Chromium at the window widths, text sizes and panel
// widths it must work at (docs/engineering/STYLING.md, Supported width). Fails on any control
// outside its pane or covered, any cut-off card, overlapping panels, and any logged error.
//   npm run smoke:layout [-- <screenshot dir>]     CHROME=<binary> to pick the browser
import { openSmokePage, sleep } from './smokeBrowser.mjs';

const FILE = 'packages/storefront/app/components/checkout/delivery_options_summary.ts';
const NODE = 'Open Summary'; // a map box with three files
const OPEN_PANELS = ['Show agents and files', 'Show drafts']; // closed on entering the code view

// Each case starts from a fresh page, except one with `resize`: that goes on from the last.
const CASES = [
  { name: '1024', width: 1024, clicks: [FILE], expect: { code: true, map: 'hidden' } },
  { name: '1160', width: 1160, clicks: [FILE], expect: { code: true, map: 'beside' } },
  { name: '1280', width: 1280, clicks: [FILE], expect: { code: true, map: 'beside' } },
  {
    name: '1024-large-text',
    width: 1024,
    query: 'scale=1.5',
    clicks: [FILE],
    expect: { code: true, map: 'hidden' },
  },
  {
    name: '1160-large-text',
    width: 1160,
    query: 'scale=1.5',
    clicks: [FILE],
    expect: { code: true, map: 'beside' },
  },
  {
    name: '1100-wide-panels-saved',
    width: 1100,
    query: 'rail=480&drafts=720',
    clicks: [FILE],
    expect: { code: true, map: 'hidden' },
  },
  {
    name: '1100-wide-panels-saved-agent-details',
    resize: true,
    width: 1100,
    clicks: ['Security'],
    expect: { code: true, map: 'hidden', drawer: true },
  },
  {
    name: '1700-wide-panels-back',
    resize: true,
    width: 1700,
    clicks: ['Security'],
    expect: { code: true, map: 'hidden', rail: 480, drafts: 720 },
  },
  {
    name: '1024-rail-hidden',
    width: 1024,
    clicks: [NODE, 'Agents and files'],
    expect: { code: true, map: 'beside' },
  },
  {
    name: '1024-code-closed',
    width: 1024,
    clicks: [NODE, 'Close code view'],
    expect: { map: 'alone' },
  },
  {
    name: '1024-full-screen',
    width: 1024,
    clicks: [NODE, 'Expand to code view'],
    expect: { code: true, full: true, map: 'hidden' },
  },
  {
    name: '1024-full-screen-panels-open',
    width: 1024,
    clicks: [NODE, 'Expand to code view', ...OPEN_PANELS],
    expect: { code: true, full: true, map: 'hidden' },
  },
  {
    name: '1024-full-screen-panels-open-large-text',
    width: 1024,
    query: 'scale=1.5',
    clicks: [NODE, 'Expand to code view', ...OPEN_PANELS],
    expect: { code: true, full: true, map: 'hidden' },
  },
  {
    name: '900',
    width: 900,
    clicks: [FILE],
    expect: { code: true, map: 'hidden', scrolls: true },
  },
];

const page = await openSmokePage('layout');
let failed = false;
for (const { name, width, query = '', clicks, expect, resize = false } of CASES) {
  await page.setWindow(width, 800);
  if (!resize) await page.open(query);
  await sleep(500);
  const measured = await page.evaluate(
    `window.smokeLayout(${JSON.stringify(clicks)}, ${JSON.stringify(expect)})`,
  );
  const shot = await page.screenshot(`layout-${name}`);
  const problems = [
    ...(measured ?? ['the page could not be measured']),
    ...[...new Set(page.errors())].map((e) => `console: ${e}`),
  ];
  console.log(`${problems.length > 0 ? 'FAIL' : 'ok'}  ${name}  ${shot}`);
  for (const p of problems) console.log(`      ${p}`);
  failed ||= problems.length > 0;
}

page.close();
process.exit(failed ? 1 : 0);
