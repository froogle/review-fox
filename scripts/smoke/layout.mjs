// Layout smoke check (#5, #78): production-builds web/smoke/layout.html (the real session view on
// a made-up PR) and measures it in headless Chromium at the window widths, text sizes and rail
// widths it must work at (docs/engineering/STYLING.md, Supported width): the drafts list (with a
// draft expanded to show its code), the map (alone and beside the code) and the full-screen code
// view. Only one editor may be mounted. Fails on any control outside its
// pane or covered, any cut-off card, overlapping panels, and any logged error.
//   npm run smoke:layout [-- <screenshot dir>]     CHROME=<binary> to pick the browser
import { openSmokePage, sleep } from './browser.mjs';

const FILE = 'packages/storefront/app/components/checkout/delivery_options_summary.ts';
const NODE = 'Open Summary'; // a map box with three files
const MAP = 'Diagram'; // the Comments | Diagram switch
const DRAFT_MAP = "The map's boxes for this file and the boxes linked to them"; // under the first draft
const DRAFT_CODE = 'Open in code view'; // on the first draft card
const OPEN_RAIL = 'Show agents and files'; // closed on entering the code view
const DRAFT = 'The delivery options are sorted again on every render'; // the first draft card's title
const LAST_DRAFT = 'The price limit is inclusive'; // the third, on the same lines as the other two
const LINK = 'packages/storefront/app/services/shipping_rates.ts:12';
const RAIL_HANDLE = '[role=separator][aria-label="Resize agents and files"]';

const LIST = { list: true, map: 'hidden' };
const FULL = { code: true, full: true, map: 'hidden' };
const EXPANDED = { ...LIST, expanded: true };

// Each case starts from a fresh page, except one with `resize`: that goes on from the last.
// `drag` moves the rail's edge by that many px first.
const CASES = [
  // The drafts list in the main area.
  { name: '1024-list', width: 1024, clicks: [], expect: LIST },
  { name: '1280-list', width: 1280, clicks: [], expect: LIST },
  { name: '1024-list-large-text', width: 1024, query: 'scale=1.5', clicks: [], expect: LIST },
  { name: '1600-list-expanded', width: 1600, clicks: [DRAFT], expect: { ...EXPANDED, wide: true } },
  { name: '2560-list-expanded', width: 2560, clicks: [DRAFT], expect: { ...EXPANDED, wide: true } },
  { name: '1600-list', width: 1600, clicks: [], expect: { ...LIST, wide: true } },
  { name: '2560-list', width: 2560, clicks: [], expect: { ...LIST, wide: true } },
  { name: '1280-one-line-draft-code', width: 1280, clicks: [LAST_DRAFT], expect: EXPANDED },
  // A draft expanded, with its code under it (#80); then in the full-screen code view and back.
  { name: '1024-list-expanded', width: 1024, clicks: [DRAFT], expect: EXPANDED },
  { name: '1280-list-expanded', width: 1280, clicks: [DRAFT], expect: EXPANDED },
  {
    name: '1024-list-expanded-large-text',
    width: 1024,
    query: 'scale=1.5',
    clicks: [DRAFT],
    expect: EXPANDED,
  },
  { name: '1024-expanded-full-file', width: 1024, clicks: [DRAFT, 'Open full file'], expect: FULL },
  {
    name: '1024-expanded-full-file-back',
    width: 1024,
    clicks: [DRAFT, 'Open full file', '← Back to drafts'],
    expect: EXPANDED,
  },
  // The map, alone and beside a box's code.
  { name: '1024-map', width: 1024, clicks: [MAP], expect: { map: 'alone' } },
  { name: '1600-map', width: 1600, clicks: [MAP], expect: { map: 'alone' } },
  { name: '2560-map', width: 2560, clicks: [MAP], expect: { map: 'alone' } },
  { name: '1024-map-wide', width: 1024, query: 'widemap', clicks: [MAP], expect: { map: 'alone' } },
  // The map around a draft's file, under the draft.
  { name: '1024-draft-map', width: 1024, clicks: [DRAFT_MAP], expect: LIST },
  { name: '1600-draft-map', width: 1600, clicks: [DRAFT_MAP], expect: LIST },
  {
    name: '1280-grouped-map',
    width: 1280,
    query: 'groupedmap',
    clicks: [MAP],
    expect: { map: 'alone' },
  },
  {
    name: '1600-grouped-map',
    width: 1600,
    query: 'groupedmap',
    clicks: [MAP],
    expect: { map: 'alone' },
  },
  {
    name: '1024-grouped-map-collapsed',
    width: 1024,
    query: 'groupedmap',
    clicks: [MAP, 'Collapse all'],
    expect: { map: 'alone' },
  },
  {
    name: '1280-grouped-draft-map',
    width: 1280,
    query: 'groupedmap',
    clicks: [DRAFT_MAP],
    expect: LIST,
  },
  {
    name: '1600-grouped-draft-map',
    width: 1600,
    query: 'groupedmap',
    clicks: [DRAFT_MAP],
    expect: LIST,
  },
  {
    name: '1280-off-map-draft',
    width: 1280,
    query: 'groupedmap&offmap',
    clicks: [DRAFT_MAP],
    expect: LIST,
  },
  {
    name: '1024-map-code',
    width: 1024,
    clicks: [MAP, NODE],
    expect: { code: true, map: 'beside' },
  },
  {
    name: '1024-map-code-large-text',
    width: 1024,
    query: 'scale=1.5',
    clicks: [MAP, NODE],
    expect: { code: true, map: 'beside' },
  },
  {
    name: '1024-map-code-rail-hidden',
    width: 1024,
    clicks: [MAP, NODE, 'Agents and files'],
    expect: { code: true, map: 'beside' },
  },
  {
    name: '1024-map-code-closed',
    width: 1024,
    clicks: [MAP, NODE, 'Close code view'],
    expect: { map: 'alone' },
  },
  // A rail saved wide: the main area keeps its 480, and the code covers the map there.
  {
    name: '960-wide-rail-saved',
    width: 960,
    query: 'rail=480',
    clicks: [MAP, NODE],
    expect: { code: true, map: 'hidden', rail: 480 },
  },
  {
    name: '960-wide-rail-saved-agent-details',
    resize: true,
    width: 960,
    clicks: ['Security'],
    expect: { code: true, map: 'hidden', drawer: true },
  },
  {
    name: '1700-wide-rail-back',
    resize: true,
    width: 1700,
    clicks: ['Security'],
    expect: { code: true, map: 'beside', rail: 480 },
  },
  // At 800px the rail has room for 320 of its saved 480: dragged in, it can be dragged back.
  {
    name: '800-rail-before-drag',
    width: 800,
    query: 'rail=480',
    clicks: [],
    expect: { ...LIST, rail: 320 },
  },
  {
    name: '800-rail-dragged-in',
    resize: true,
    width: 800,
    drag: -60,
    clicks: [],
    expect: { ...LIST, rail: 260 },
  },
  {
    name: '800-rail-dragged-back',
    resize: true,
    width: 800,
    drag: 60,
    clicks: [],
    expect: { ...LIST, rail: 320 },
  },
  // The full-screen code view with the draft margin: from a draft, a changed file and the map.
  { name: '1024-full-screen-draft', width: 1024, clicks: [DRAFT_CODE], expect: FULL },
  // A draft after others on its lines: the earlier cards stay in the code view (#80).
  {
    name: '1024-full-screen-shared-lines',
    width: 1024,
    clicks: [LAST_DRAFT, 'Open full file'],
    expect: FULL,
  },
  { name: '1024-full-screen-file', width: 1024, clicks: [FILE], expect: FULL },
  { name: '1600-full-screen-link', width: 1600, clicks: [LINK], expect: { ...FULL, linked: true } },
  {
    name: '1024-full-screen-from-map',
    width: 1024,
    clicks: [MAP, NODE, 'Expand to code view'],
    expect: FULL,
  },
  {
    name: '1024-full-screen-rail-open',
    width: 1024,
    clicks: [DRAFT_CODE, OPEN_RAIL],
    expect: FULL,
  },
  {
    name: '1024-full-screen-rail-open-large-text',
    width: 1024,
    query: 'scale=1.5',
    clicks: [DRAFT_CODE, OPEN_RAIL],
    expect: FULL,
  },
  { name: '1024-reviewing', width: 1024, query: 'reviewing', clicks: [], expect: LIST },
  {
    name: '1024-reviewing-large-text',
    width: 1024,
    query: 'reviewing&scale=1.5',
    clicks: [],
    expect: LIST,
  },
  // Under the rail's and the main area's minimums: the area under the header scrolls.
  { name: '640', width: 640, clicks: [], expect: { ...LIST, scrolls: true } },
  { name: '1024-home', width: 1024, query: 'home', page: true },
  { name: '1600-home', width: 1600, query: 'home', page: true },
  { name: '2560-home', width: 2560, query: 'home', page: true },
  { name: '1280-repo', width: 1280, query: 'repo', page: true },
  { name: '1600-repo', width: 1600, query: 'repo', page: true },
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

for (const {
  name,
  width,
  query = '',
  clicks,
  expect,
  resize = false,
  drag,
  page: plain,
} of CASES) {
  page.takeErrors();
  await page.resize(width, 800);
  if (!resize) await page.open(query);
  await sleep(500);
  if (plain) {
    await page.waitFor('!!document.querySelector("main")');
    const measured = await page.evaluate('window.smokePage()');
    await page.report(name, [...measured, ...page.takeErrors().map((e) => `console: ${e}`)]);
    continue;
  }
  await page.waitFor('!!window.smokeLayout');
  if (drag) {
    await dragRail(drag);
    await sleep(500); // the map frames itself again
  }
  const measured = await page.evaluate(
    `window.smokeLayout(${JSON.stringify(clicks)}, ${JSON.stringify(expect)})`,
  );
  const errors = new Set(page.takeErrors().map((e) => `console: ${e}`));
  await page.report(name, [...measured, ...errors]);
}

await page.finish();
