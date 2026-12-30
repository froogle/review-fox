import { openSmokePage, sleep } from './browser.mjs';
import { casesToRun } from './casesToRun.ts';
import { growingBoxCases } from './growingBoxes.mjs';

const FILE = 'packages/storefront/app/components/checkout/delivery_options_summary.ts';
const NODE = 'Open Summary';
const MAP = 'Diagram';
const DRAFT_MAP = "The map's boxes for this file and the boxes linked to them";
const DRAFT_CODE = `Go to ${FILE}:48–49`;
const OPEN_RAIL = 'Show agents and files';
const DRAFT = 'The delivery options are sorted again on every render';
const LAST_DRAFT = 'The price limit is inclusive';
const LINK = 'packages/storefront/app/services/shipping_rates.ts:12';
const CLOSE_DRAFT = 'Code';
const RERUN = 'Re-run everything';
const FOLLOW_UPS = 'Follow-ups (1)';
const RAIL_HANDLE = '[role=separator][aria-label="Resize agents and files"]';

const terminalMessageCheck = (page) => page.evaluate('window.smokeTerminalMessage()');
const rerunConfirmCheck = (page) => page.evaluate('window.smokeRerunConfirm()');
const RERUN_STARTED = 2;
const rerunProgressCheck = (page) => page.evaluate(`window.smokeRerunProgress(${RERUN_STARTED})`);
const promptCheck = (page) => page.evaluate('window.smokePrompt()');
const promptSaveErrorCheck = (page) => page.evaluate('window.smokePromptSaveError()');
const dotSpacingCheck = (page) =>
  page.evaluate(`(() => {
    const line = document.querySelector('.scan-folders');
    if (!line) return ['the start page shows no scan folders line'];
    const range = document.createRange();
    const chars = [];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      [...node.data].forEach((c, i) => {
        if (c.trim() === '') return;
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        chars.push({ dot: c === '·', r: range.getBoundingClientRect() });
      });
    const dots = chars.filter((c) => c.dot);
    if (dots.length < 3) return ['the scan folders line has ' + dots.length + ' dots, expected 3'];
    return dots.flatMap(({ r: dot }, n) => {
      const mid = dot.top + dot.height / 2;
      const row = chars.filter((c) => !c.dot && c.r.top <= mid && c.r.bottom >= mid).map((c) => c.r);
      const before = row.filter((r) => r.right <= dot.left + 0.5).map((r) => r.right);
      const after = row.filter((r) => r.left >= dot.right - 0.5).map((r) => r.left);
      if (!before.length || !after.length) return [];
      const left = dot.left - Math.max(...before);
      const right = Math.min(...after) - dot.right;
      return Math.abs(left - right) <= 1
        ? []
        : ['dot ' + (n + 1) + ' has ' + left.toFixed(1) + 'px of space on its left and ' + right.toFixed(1) + 'px on its right'];
    });
  })()`);
const boxOverlapCheck = (page) =>
  page.evaluate(`(() => {
    const boxes = [...document.querySelectorAll('.react-flow__node-component, .react-flow__node-summary')]
      .map((el) => ({ name: el.textContent.trim().slice(0, 40), r: el.getBoundingClientRect() }));
    const overlap = (a, b) =>
      Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left),
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    const problems = boxes.length ? [] : ['no boxes drawn'];
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
      const by = overlap(a.r, b.r);
      if (by > 1) problems.push(\`"\${a.name}" and "\${b.name}" overlap by \${Math.round(by)}px\`);
    }));
    return problems;
  })()`);
const spinnerCheck = (page) =>
  page.evaluate(`(() => {
    const spinners = [...document.querySelectorAll('.agent-tile > .spinner')];
    if (spinners.length === 0) return ['no agent tile shows the queued spinner'];
    return spinners.flatMap((s) => {
      const r = s.getBoundingClientRect();
      const t = s.parentElement.getBoundingClientRect();
      const off = Math.max(
        Math.abs(r.left + r.width / 2 - (t.left + t.width / 2)),
        Math.abs(r.top + r.height / 2 - (t.top + t.height / 2)),
      );
      return off <= 1 ? [] : ['a queued spinner is ' + off + 'px off the centre of its tile'];
    });
  })()`);
const PR82_MAP = { query: 'pr82map', expect: { map: 'alone' }, after: boxOverlapCheck };

const LIST = { list: true, map: 'hidden' };
const CONFIRM = { ...LIST, confirm: true };
const FULL = { code: true, full: true, map: 'hidden' };
const EXPANDED = { ...LIST, expanded: true };
const REVIEWING = { ...LIST, progress: true };
const FINISHED = { ...LIST, finished: true };

const CASES = [
  { name: '1024-list', width: 1024, clicks: [], expect: LIST },
  { name: '1280-list', width: 1280, clicks: [], expect: LIST },
  { name: '1024-list-large-text', width: 1024, query: 'scale=1.5', clicks: [], expect: LIST },
  { name: '1600-list-expanded', width: 1600, clicks: [DRAFT], expect: EXPANDED },
  { name: '2560-list-expanded', width: 2560, clicks: [DRAFT], expect: EXPANDED },
  { name: '1600-list', width: 1600, clicks: [], expect: LIST },
  { name: '2560-list', width: 2560, clicks: [], expect: LIST },
  { name: '1280-one-line-draft-code', width: 1280, clicks: [LAST_DRAFT], expect: EXPANDED },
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
  { name: '1024-map', width: 1024, clicks: [MAP], expect: { map: 'alone' } },
  { name: '1600-map', width: 1600, clicks: [MAP], expect: { map: 'alone' } },
  { name: '2560-map', width: 2560, clicks: [MAP], expect: { map: 'alone' } },
  { name: '1024-map-wide', width: 1024, query: 'widemap', clicks: [MAP], expect: { map: 'alone' } },
  { name: '1024-draft-map', width: 1024, clicks: [DRAFT_MAP], expect: LIST },
  { name: '1600-draft-map', width: 1600, clicks: [DRAFT_MAP], expect: LIST },
  { name: '2560-draft-map', width: 2560, clicks: [DRAFT_MAP], expect: LIST },
  {
    name: '1600-draft-closed',
    width: 1600,
    clicks: [DRAFT, CLOSE_DRAFT],
    expect: LIST,
  },
  {
    name: '1600-follow-ups',
    width: 1600,
    query: 'toanswer',
    clicks: [FOLLOW_UPS],
    expect: LIST,
  },
  {
    name: '1600-draft-switched',
    width: 1600,
    clicks: [DRAFT, LAST_DRAFT],
    expect: EXPANDED,
  },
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
  { name: '1024-pr82-map', width: 1024, clicks: [MAP], ...PR82_MAP },
  { name: '1600-pr82-map', width: 1600, clicks: [MAP], ...PR82_MAP },
  { name: '2560-pr82-map', width: 2560, clicks: [MAP], ...PR82_MAP },
  { name: '1600-pr82-map-expanded', width: 1600, clicks: [MAP, 'Expand all'], ...PR82_MAP },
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
  { name: '1024-full-screen-draft', width: 1024, clicks: [DRAFT_CODE], expect: FULL },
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
  {
    name: '1024-reviewing',
    width: 1024,
    query: 'reviewing',
    clicks: [],
    expect: REVIEWING,
    after: spinnerCheck,
  },
  {
    name: '1024-reviewing-large-text',
    width: 1024,
    query: 'reviewing&scale=1.5',
    clicks: [],
    expect: REVIEWING,
    after: spinnerCheck,
  },
  { name: '1600-reviewing', width: 1600, query: 'reviewing', clicks: [], expect: REVIEWING },
  { name: '2560-reviewing', width: 2560, query: 'reviewing', clicks: [], expect: REVIEWING },
  {
    name: '2560-reviewing-large-text',
    width: 2560,
    query: 'reviewing&scale=1.5',
    clicks: [],
    expect: REVIEWING,
  },
  {
    name: '640-reviewing',
    width: 640,
    height: 1100,
    query: 'reviewing',
    clicks: [],
    expect: { ...REVIEWING, scrolls: true },
  },
  {
    name: '640x800-reviewing',
    width: 640,
    query: 'reviewing',
    clicks: [],
    expect: { ...REVIEWING, scrolls: true },
  },
  {
    name: '680x800-reviewing',
    width: 680,
    query: 'reviewing',
    clicks: [],
    expect: { ...REVIEWING, scrolls: true },
  },
  {
    name: '700x800-reviewing-large-text',
    width: 700,
    query: 'reviewing&scale=1.5',
    clicks: [],
    expect: { ...REVIEWING, scrolls: true },
  },
  { name: '720x800-reviewing', width: 720, query: 'reviewing', clicks: [], expect: REVIEWING },
  {
    name: '1024-code-pane-slides-in',
    width: 1024,
    clicks: [MAP],
    expect: { map: 'alone' },
    after: (page) => page.evaluate(`window.smokeSlideOverflow(${JSON.stringify(NODE)})`),
  },
  { name: '1024-finished', width: 1024, query: 'finished', clicks: [], expect: FINISHED },
  { name: '1600-finished', width: 1600, query: 'finished', clicks: [], expect: FINISHED },
  { name: '2560-finished', width: 2560, query: 'finished', clicks: [], expect: FINISHED },
  {
    name: '2560-finished-large-text',
    width: 2560,
    query: 'finished&scale=1.5',
    clicks: [],
    expect: FINISHED,
  },
  {
    name: '640-finished',
    width: 640,
    query: 'finished',
    clicks: [],
    expect: { ...FINISHED, scrolls: true },
  },
  {
    name: '1024-rerun-confirm',
    width: 1024,
    clicks: [RERUN],
    expect: CONFIRM,
    after: rerunConfirmCheck,
  },
  {
    name: '1024-rerun-confirm-large-text',
    width: 1024,
    query: 'scale=1.5',
    clicks: [RERUN],
    expect: CONFIRM,
    after: rerunConfirmCheck,
  },
  {
    name: '640-rerun-confirm',
    width: 640,
    clicks: [RERUN],
    expect: { ...CONFIRM, scrolls: true },
    after: rerunConfirmCheck,
  },
  {
    name: '1024-rerun-progress',
    width: 1024,
    clicks: [RERUN],
    expect: CONFIRM,
    after: rerunProgressCheck,
  },
  {
    name: '1024-rerun-progress-large-text',
    width: 1024,
    query: 'scale=1.5',
    clicks: [RERUN],
    expect: CONFIRM,
    after: rerunProgressCheck,
  },
  {
    name: '1024-prompt',
    width: 1024,
    clicks: ['Instructions'],
    expect: CONFIRM,
    after: promptCheck,
  },
  {
    name: '1024-prompt-large-text',
    width: 1024,
    query: 'scale=1.5',
    clicks: ['Instructions'],
    expect: CONFIRM,
    after: promptCheck,
  },
  {
    name: '1024-prompt-save-error',
    width: 1024,
    query: 'promptsavefails',
    clicks: ['Instructions', 'Save'],
    expect: CONFIRM,
    after: promptSaveErrorCheck,
  },
  { name: '640', width: 640, clicks: [], expect: { ...LIST, scrolls: true } },
  { name: '1024-home', width: 1024, query: 'home', page: true, after: dotSpacingCheck },
  { name: '1600-home', width: 1600, query: 'home', page: true },
  { name: '2560-home', width: 2560, query: 'home', page: true },
  { name: '2560-home-update', width: 2560, query: 'home&update', page: true },
  { name: '1280-repo', width: 1280, query: 'repo', page: true },
  { name: '1600-repo', width: 1600, query: 'repo', page: true },
  { name: '2560-repo', width: 2560, query: 'repo', page: true },
  {
    name: '1024-broken-workspace',
    width: 1024,
    query: 'broken',
    screen: { clicks: [], says: 'Rebuild workspace' },
  },
  {
    name: '1024-broken-workspace-head-gone',
    width: 1024,
    query: 'broken',
    screen: { clicks: ['Rebuild workspace'], says: 'its 3 unposted drafts' },
  },
  { name: '1280-repo-no-remote', width: 1280, query: 'repo&noremote', page: true },
  {
    name: '1280-repo-pasted-other-repo',
    width: 1280,
    query: 'repo',
    page: true,
    steps: 'window.smokePaste("https://github.com/evil/x/pull/3")',
  },
  { name: '1280-home-same-name-repos', width: 1280, query: 'home&samename', page: true },
  {
    name: '1280-repo-reopen-review',
    width: 1280,
    query: 'repo&reopen',
    page: true,
    steps: 'window.smokePress("Review my changes")',
  },
  { name: '1280-rebase-poll-error', width: 1280, query: 'rebasepoll&newcommits', rebase: true },
  {
    name: '1024-open-in-terminal',
    width: 1024,
    query: 'reviewing&terminals',
    clicks: ['Open in terminal'],
    expect: REVIEWING,
    after: terminalMessageCheck,
  },
  {
    name: '1024-open-in-terminal-large-text',
    width: 1024,
    query: 'reviewing&terminals&scale=1.5',
    clicks: ['Open in terminal'],
    expect: REVIEWING,
    after: terminalMessageCheck,
  },
];

const EDITED = [
  { id: 1, fill: 'any' },
  { id: 4, fill: 'any' },
  { id: 5, fill: 'scrolls' },
  { id: 6, fill: 'fits' },
];

const EDIT_SIZES = [{ width: 1024 }, { width: 1440 }, { width: 1600 }, { width: 2560 }];
const EDIT_CASES = [...EDIT_SIZES, { width: 1024, large: true }].flatMap(({ width, large }) =>
  EDITED.flatMap(({ id, fill }) =>
    ['list', 'margin'].map((place) => ({
      name: `${width}-edit-draft-${id}-${place}${large ? '-large-text' : ''}`,
      width,
      query: `editing=${id}${large ? '&scale=1.5' : ''}`,
      edit: { id, place, fill },
      expect: place === 'list' ? LIST : FULL,
    })),
  ),
);

const THREAD_CARD = 'li.review-card[aria-label^="Thread by"]';

async function showThreadCard(page) {
  await page.evaluate(
    `[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.startsWith('Follow-ups')).click()`,
  );
  const shown = await page.waitFor(`(() => {
    const card = document.querySelector('${THREAD_CARD}');
    card?.scrollIntoView({ block: 'center' });
    return !!card?.querySelector('textarea[aria-label="Your reply"]');
  })()`);
  await sleep(300);
  return shown ? [] : ['the Follow-ups tab shows no thread card with a reply box'];
}

const THREAD_CASES = [
  {
    name: '1280-follow-up-thread',
    width: 1280,
    query: 'toanswer',
    clicks: [],
    expect: LIST,
    after: showThreadCard,
  },
  {
    name: '1280-follow-up-thread-added',
    width: 1280,
    query: 'toanswer&added',
    clicks: [],
    expect: LIST,
    after: showThreadCard,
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

const allCases = [...CASES, ...THREAD_CASES, ...EDIT_CASES, ...growingBoxCases(FILE)];
const chosenCases = casesToRun(allCases, process.env);

for (const {
  name,
  width,
  height = 800,
  query = '',
  clicks,
  expect,
  resize = false,
  drag,
  page: plain,
  edit,
  screen,
  rebase,
  after,
  leave,
  steps,
} of chosenCases) {
  page.takeErrors();
  await page.resize(width, height);
  if (!resize) await page.open(query);
  await sleep(500);
  if (plain) {
    await page.waitFor('!!document.querySelector("main")');
    if (steps) await page.evaluate(steps);
    const measured = await page.evaluate('window.smokePage()');
    const extra = after ? await after(page) : [];
    await page.report(name, [
      ...measured,
      ...extra,
      ...page.takeErrors().map((e) => `console: ${e}`),
    ]);
    continue;
  }
  if (screen) {
    await page.waitFor('!!window.smokeScreen');
    const measured = await page.evaluate(
      `window.smokeScreen(${JSON.stringify(screen.clicks)}, ${JSON.stringify(screen.says)})`,
    );
    await page.report(name, [...measured, ...page.takeErrors().map((e) => `console: ${e}`)]);
    continue;
  }
  await page.waitFor('!!window.smokeLayout');
  if (rebase) {
    await page.report(name, [
      ...(await page.evaluate('window.smokeRebaseBoxes()')),
      ...page.takeErrors().map((e) => `console: ${e}`),
    ]);
    continue;
  }
  if (drag) {
    await dragRail(drag);
    await sleep(500); // the map frames itself again
  }
  const measured = await page.evaluate(
    edit
      ? `window.smokeEditor(${JSON.stringify(edit)}, ${JSON.stringify(expect)})`
      : `window.smokeLayout(${JSON.stringify(clicks)}, ${JSON.stringify(expect)})`,
  );
  const extra = after ? await after(page) : [];
  const errors = new Set(page.takeErrors().map((e) => `console: ${e}`));
  await page.report(name, [...measured, ...extra, ...errors]);
  if (leave) await leave(page);
}

const OLD_PATH = 'packages/storefront/app/helpers/delivery_estimate.ts';
const OLD_FOLDER = 'helpers/';
const FILE_NAMES = [
  `modified ${FILE} +4 −1`,
  'modified packages/storefront/app/components/checkout/delivery_address_form.ts +4 −1',
  'modified packages/storefront/app/services/shipping_rates.ts +4 −1',
  'modified docs/adr/0002-hc-runner.md +4 −1',
  'modified README.md +4 −1',
  `renamed ${OLD_PATH} → packages/storefront/app/components/checkout/delivery_estimate.ts +0 −0`,
];

async function accessibleNameProblems() {
  const { nodes } = await page.send('Accessibility.getFullAXTree');
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const list = nodes.find((n) => n.role?.value === 'list' && n.name?.value === 'Changed files');
  const inList = (n) => n !== undefined && (n === list || inList(byId.get(n.parentId)));
  const buttons = nodes
    .filter((n) => n.role?.value === 'button' && inList(n))
    .map((n) => n.name?.value);
  const visibleRowTexts =
    await page.evaluate(`[...document.querySelectorAll('ul[aria-label="Changed files"] button')]
    .map((row) => {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const texts = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.parentElement.closest('.visually-hidden')) texts.push(n.textContent);
      }
      return texts.join('');
    })`);
  return [
    ...FILE_NAMES.filter((name) => !buttons.includes(name)).map(
      (name) => `no Changed files button is named "${name}" (names: ${JSON.stringify(buttons)})`,
    ),
    ...visibleRowTexts
      .filter((text) => text.includes('→') || text.includes(OLD_FOLDER))
      .map((text) => `a Changed files row shows the old path: "${text}"`),
  ];
}

await page.resize(1600, 800);
await page.open('');
await page.waitFor('!!window.smokeLayout');
await page.report('1600-file-names-read', await accessibleNameProblems());

await page.finish();
