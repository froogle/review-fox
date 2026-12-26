import { openSmokePage, sleep } from './browser.mjs';

const DIAGRAM = 'section[aria-label="System diagram"]';
const DRAFT_MAP = "The map's boxes for this file and the boxes linked to them";
const KINDS = ['labelled', 'unlabelled', 'backward', 'lane', 'down'];
const SETTLE = 2500;

const page = await openSmokePage('mapCanvas');

const view = String.raw`(() => {
  const t = document.querySelector('.react-flow__viewport')?.style.transform ?? '';
  const zoom = Math.round(Number(/scale\(([^)]+)\)/.exec(t)?.[1]) * 1000) / 1000;
  const half = (v) => Math.round(v * 2) / 2;
  const cards = [...document.querySelectorAll('.react-flow__node-component, .react-flow__node-summary')]
    .map((n) => {
      const r = n.getBoundingClientRect();
      return n.dataset.id + ' at ' + half(r.left) + ',' + half(r.top);
    })
    .toSorted();
  return ['zoom ' + zoom, ...cards];
})()`;

const moved = (views) =>
  views
    .map((v, i) => {
      const at = Math.max(...[v, views[0]].map((w) => w.length)) - 1;
      const first = v.findIndex((c, j) => c !== views[0][j]);
      const j = first === -1 ? at : first;
      return `opening ${i + 1} shows ${v[j] ?? 'fewer cards'}, opening 1 ${views[0][j] ?? 'fewer cards'}`;
    })
    .filter((_, i) => views[i].join('\n') !== views[0].join('\n'));

const linkEnds = String.raw`(() => {
  const t = document.querySelector('.react-flow__viewport').style.transform;
  const scale = Number(/scale\(([^)]+)\)/.exec(t)[1]);
  const card = (id) =>
    document.querySelector('.react-flow__node[data-id="' + id + '"]')?.getBoundingClientRect();
  const nearest = (p, r) => {
    const gaps = { left: r.left - p.x, right: p.x - r.right, top: r.top - p.y, bottom: p.y - r.bottom };
    const side = Object.keys(gaps).reduce((a, b) => (Math.abs(gaps[a]) <= Math.abs(gaps[b]) ? a : b));
    return { side, gap: gaps[side] / scale };
  };
  const STEPS = { 'left,right': 'backward', 'left,left': 'lane', 'bottom,top': 'down' };
  const kinds = new Set();
  const problems = [];
  for (const g of document.querySelectorAll('.react-flow__edge')) {
    const name = g.getAttribute('aria-label');
    const [, from, to] = /^(\S+) → ([^:]+)/.exec(name);
    const path = g.querySelector('path.react-flow__edge-path');
    const m = path.getScreenCTM();
    const at = (l) => {
      const p = path.getPointAtLength(l);
      return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
    };
    const [a, b] = [card(from), card(to)];
    if (!a || !b) {
      problems.push(name + ': no card for one of its ends');
      continue;
    }
    const start = nearest(at(0), a);
    const end = nearest(at(path.getTotalLength()), b);
    const type = /react-flow__edge-(\w+)/.exec(g.getAttribute('class'))[1];
    const kind =
      type === 'placed' ? 'labelled'
      : type === 'default' ? 'unlabelled'
      : (STEPS[start.side + ',' + end.side] ?? type + ' ' + start.side + '→' + end.side);
    kinds.add(kind);
    for (const [where, id, e] of [['starts', from, start], ['ends', to, end]])
      if (Math.abs(e.gap) > 1)
        problems.push(
          name + ' (' + kind + ') ' + where + ' ' + e.gap.toFixed(1) + 'px ' +
            (e.gap > 0 ? 'outside' : 'inside') + ' the ' + e.side + ' border of ' + id,
        );
  }
  return { scale, kinds: [...kinds], problems };
})()`;

const controls = (root) => `(() => {
  const root = document.querySelector(${JSON.stringify(root)});
  if (!root) return { count: 0, more: false, problems: ['no ${root} on the page'] };
  const buttons = [...root.querySelectorAll('.react-flow__controls-button')];
  const legend = root.querySelector('.diagram-legend')?.getBoundingClientRect();
  const panel = root.querySelector('.react-flow__controls')?.getBoundingClientRect();
  const problems = buttons.flatMap((b) => {
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return b.contains(hit)
      ? []
      : [(b.getAttribute('aria-label') ?? b.title) + ' is covered by ' + (hit?.className || hit?.tagName || 'nothing on screen')];
  });
  if (buttons.length === 0) problems.push('no zoom buttons');
  if (!legend) problems.push('no map legend');
  else if (panel && panel.bottom > legend.top)
    problems.push('the zoom buttons end at ' + Math.round(panel.bottom) + ', below the legend top ' + Math.round(legend.top));
  return { count: buttons.length, more: !!root.querySelector('.diagram-more-bottom'), problems };
})()`;

const zoomFloor = (root) => String.raw`(() => {
  const root = document.querySelector(${JSON.stringify(root)});
  const out = root?.querySelector('.react-flow__controls-zoomout');
  const enabled = root?.querySelector('.react-flow__controls-zoomin');
  if (!out || !enabled) return { floor: false, problems: ['no Zoom in or Zoom out button'] };
  if (!out.disabled) return { floor: false, problems: [] };
  const look = (b) => {
    const s = getComputedStyle(b.querySelector('svg'));
    return [s.color, s.fill, s.fillOpacity, s.opacity].join(' ');
  };
  const button = getComputedStyle(out);
  const alpha = (c) => {
    const a = /(?:rgba\([^,]+,[^,]+,[^,]+,|\/)\s*([\d.]+)/.exec(c);
    return a ? Number(a[1]) : 1;
  };
  const problems = [];
  if (button.opacity !== '1')
    problems.push('the disabled Zoom out button has opacity ' + button.opacity + ', so the map shows through it');
  if (alpha(button.backgroundColor) !== 1)
    problems.push('the disabled Zoom out button background ' + button.backgroundColor + ' is see-through');
  if (look(out) === look(enabled))
    problems.push('the disabled Zoom out icon looks the same as the enabled Zoom in icon: ' + look(out));
  return { floor: true, problems };
})()`;

async function pressToZoomFloor(root) {
  for (let i = 0; i < 20; i++) {
    const at = await page.evaluate(zoomFloor(root));
    if (at.floor || at.problems.length > 0) return at.problems;
    await page.evaluate(
      `document.querySelector(${JSON.stringify(root)}).querySelector('.react-flow__controls-zoomout').click()`,
    );
    await sleep(300);
  }
  return ['Zoom out never became disabled after 20 presses'];
}

async function step(name, problems, detail) {
  await page.report(name, [...problems, ...page.takeErrors().map((e) => `console: ${e}`)], detail);
}

async function openAt(theme, width, height) {
  page.takeErrors();
  await page.resize(width, height);
  await page.open(`theme=${theme}`);
  await page.waitFor('!!window.smokePress');
}

async function showDiagram() {
  const problems = await page.evaluate(`window.smokePress('Diagram')`);
  await sleep(SETTLE);
  return problems;
}

async function pinLink(name) {
  const at = await page.evaluate(`(() => {
    const path = document.querySelector('.react-flow__edge[aria-label^=${JSON.stringify(name)}] path.react-flow__edge-path');
    const p = path.getPointAtLength(path.getTotalLength() / 2);
    const m = path.getScreenCTM();
    return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
  })()`);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  await page.waitFor(`!!document.querySelector('.edge-tip.pinned')`);
}

for (const theme of ['navy', 'sand']) {
  const views = [];
  const opened = [];
  for (let i = 0; i < 3; i++) {
    await openAt(theme, 1280, 800);
    opened.push(...(await showDiagram()));
    views.push(await page.evaluate(view));
  }
  const drafts = await page.evaluate(`window.smokePress('The drafts to review and post')`);
  opened.push(...drafts, ...(await showDiagram()));
  views.push(await page.evaluate(view));
  await step(`${theme}-first-view`, [...opened, ...moved(views)], views[0][0]);

  await openAt(theme, 2000, 2200);
  const shown = await showDiagram();
  const ends = await page.evaluate(linkEnds);
  await step(
    `${theme}-link-ends`,
    [
      ...shown,
      ...(ends.scale === 1 ? [] : [`the map opened at zoom ${ends.scale}, not 1`]),
      ...KINDS.filter((k) => !ends.kinds.includes(k)).map((k) => `the map has no ${k} link`),
      ...ends.problems,
    ],
    ends.kinds.join(', '),
  );

  await openAt(theme, 1280, 800);
  const split = await showDiagram();
  await pinLink('router → auth');
  await page.evaluate(`document.querySelector('.edge-tip button[aria-label^="Open "]')?.click()`);
  for (const width of [1024, 900]) {
    await page.resize(width, 800);
    await sleep(SETTLE);
    const beside = await page.evaluate(
      `!!document.querySelector('section[aria-label^="Code of "]')`,
    );
    const c = await page.evaluate(controls(DIAGRAM));
    await step(`${theme}-controls-diagram-${width}`, [
      ...split,
      ...(beside ? [] : ['the code pane is not open beside the map']),
      ...c.problems,
    ]);
  }

  for (const height of [800, 600]) {
    await openAt(theme, 900, height);
    const shownDraft = await page.evaluate(`window.smokePress(${JSON.stringify(DRAFT_MAP)})`);
    await page.evaluate(
      `document.querySelector('.draft-diagram')?.scrollIntoView({ block: 'end' })`,
    );
    await sleep(SETTLE);
    const c = await page.evaluate(controls('.draft-diagram'));
    await step(`${theme}-controls-draft-${height}`, [
      ...shownDraft,
      ...(c.count === 5 ? [] : [`${c.count} zoom buttons on the draft's map, not 5`]),
      ...(c.more ? [] : ['no "more of the map" bar at the bottom of the draft\'s map']),
      ...c.problems,
      ...(await pressToZoomFloor('.draft-diagram')),
    ]);
  }
}

await page.finish();
