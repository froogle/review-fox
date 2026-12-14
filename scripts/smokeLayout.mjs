// Layout smoke check (#5): production-builds web/smoke/layout.html (the real session view on a
// made-up PR) and measures it in headless Chromium at the window widths, text sizes and panel
// widths it must work at (docs/engineering/STYLING.md, Supported width). Fails on any control
// outside its pane or covered, any cut-off card, overlapping panels, and any logged error.
//   npm run smoke:layout [-- <screenshot dir>]     CHROME=<binary> to pick the browser
import { openSmokePage, sleep } from './smokeBrowser.mjs';

const FILE = 'packages/storefront/app/components/checkout/delivery_options_summary.ts';
const NODE = 'Open Summary'; // a map box with three files
const OPEN_PANELS = ['Show agents and files', 'Show drafts']; // closed on entering the code view
const RAIL_HANDLE = '[role=separator][aria-label="Resize agents and files"]';

// Each case starts from a fresh page, except one with `resize`: that goes on from the last.
// `drag` moves the rail's edge by that many px first.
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
  // At 1100px the rail has room for 360 of its saved 480: dragged in, it can be dragged back.
  {
    name: '1100-rail-before-drag',
    width: 1100,
    query: 'rail=480&drafts=720',
    clicks: [],
    expect: { map: 'alone', rail: 360, drafts: 260 },
  },
  {
    name: '1100-rail-dragged-in',
    resize: true,
    width: 1100,
    drag: -60,
    clicks: [],
    expect: { map: 'alone', rail: 300, drafts: 320 },
  },
  {
    name: '1100-rail-dragged-back',
    resize: true,
    width: 1100,
    drag: 60,
    clicks: [],
    expect: { map: 'alone', rail: 360, drafts: 260 },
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
    name: '1024-full-screen-draft-open',
    width: 1024,
    clicks: ['Open in code view'],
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

// Drags the middle of the rail's handle sideways by `dx` px, with the mouse.
async function dragRail(dx) {
  const { x, y } = await page.evaluate(`(() => {
    const r = document.querySelector('${RAIL_HANDLE}').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  const mouse = (type, at) =>
    page.send('Input.dispatchMouseEvent', {
      type,
      x: at,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
  await mouse('mousePressed', x);
  await mouse('mouseMoved', x + dx);
  await mouse('mouseReleased', x + dx);
}

let failed = false;
for (const { name, width, query = '', clicks, expect, resize = false, drag } of CASES) {
  page.takeErrors();
  await page.resize(width, 800);
  if (!resize) await page.open(query);
  await sleep(500);
  await page.waitFor('!!window.smokeLayout');
  if (drag) {
    await dragRail(drag);
    await sleep(500); // the map frames itself again
  }
  const measured = await page.evaluate(
    `window.smokeLayout(${JSON.stringify(clicks)}, ${JSON.stringify(expect)})`,
  );
  const shot = await page.screenshot(`layout-${name}`);
  const problems = [...measured, ...new Set(page.takeErrors().map((e) => `console: ${e}`))];
  console.log(`${problems.length > 0 ? 'FAIL' : 'ok'}  ${name}  ${shot}`);
  for (const p of problems) console.log(`      ${p}`);
  failed ||= problems.length > 0;
}

await page.close();
process.exit(failed ? 1 : 0);
