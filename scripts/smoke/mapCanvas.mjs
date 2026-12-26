import { openSmokePage, sleep } from './browser.mjs';

const DIAGRAM = 'section[aria-label="System diagram"]';
const DRAFT_MAP = "The map's boxes for this file and the boxes linked to them";
const KINDS = ['labelled', 'unlabelled', 'backward', 'lane', 'down'];

const page = await openSmokePage('mapCanvas');

const mapState = (root) => `(() => {
  const root = document.querySelector(${JSON.stringify(root)});
  if (!root) return { ready: false, sig: 'no map' };
  const transform = root.querySelector('.react-flow__viewport')?.style.transform ?? '';
  const pane = root.querySelector('.react-flow__pane')?.getBoundingClientRect();
  const nodes = [...root.querySelectorAll('.react-flow__node')];
  const unmeasured = nodes.filter((n) => getComputedStyle(n).visibility === 'hidden').length;
  const rect = (r) => [r.left, r.top, r.width, r.height].join(',');
  const sig = [
    transform,
    pane ? rect(pane) : 'no pane',
    nodes.length,
    unmeasured,
    ...[...root.querySelectorAll('.react-flow__edge-path')].map((p) => p.getAttribute('d')),
    ...[...root.querySelectorAll('.react-flow__handle')].map((h) => rect(h.getBoundingClientRect())),
  ].join('|');
  return { ready: transform !== '' && nodes.length > 0 && unmeasured === 0, sig };
})()`;

async function settle(root = DIAGRAM) {
  let last = null;
  let same = 0;
  for (let i = 0; i < 150; i++) {
    await sleep(100);
    const { ready, sig } = await page.evaluate(mapState(root));
    same = ready && sig === last ? same + 1 : 0;
    last = sig;
    if (same >= 5) return [];
  }
  return [`the map in ${root} did not settle within 15s`];
}

const viewOf = (round) => String.raw`(() => {
  const t = document.querySelector('.react-flow__viewport')?.style.transform ?? '';
  const zoom = Math.round(Number(/scale\(([^)]+)\)/.exec(t)?.[1]) * 1000) / 1000;
  const half = ${round} ? (v) => Math.round(v * 2) / 2 : (v) => v;
  const cards = [...document.querySelectorAll('.react-flow__node-component, .react-flow__node-summary')]
    .map((n) => {
      const r = n.getBoundingClientRect();
      return n.dataset.id + ' at ' + half(r.left) + ',' + half(r.top);
    })
    .toSorted();
  return ['zoom ' + zoom, ...cards];
})()`;
const view = viewOf(true);
const exactView = viewOf(false);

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
    const [v, from, to] = side === 'left' || side === 'right' ? [p.y, r.top, r.bottom] : [p.x, r.left, r.right];
    return { side, gap: gaps[side] / scale, past: Math.max(from - v, v - to, 0) / scale };
  };
  const onScreen = (selector) =>
    [...document.querySelectorAll(selector)].filter((n) => {
      const r = n.getBoundingClientRect();
      return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    }).length;
  const STEPS = { 'left,right': 'backward', 'left,left': 'lane', 'bottom,top': 'down' };
  const kinds = new Set();
  const problems = [];
  for (const g of document.querySelectorAll('.react-flow__edge')) {
    const name = g.getAttribute('aria-label');
    const [, from, to] = /^(\S+) → (\S+?)(?:: |$)/.exec(name);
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
    for (const [where, id, e] of [['starts', from, start], ['ends', to, end]]) {
      if (Math.abs(e.gap) > 1)
        problems.push(
          name + ' (' + kind + ') ' + where + ' ' + e.gap.toFixed(1) + 'px ' +
            (e.gap > 0 ? 'outside' : 'inside') + ' the ' + e.side + ' border of ' + id,
        );
      if (e.past > 1)
        problems.push(
          name + ' (' + kind + ') ' + where + ' ' + e.past.toFixed(1) + 'px past the end of the ' +
            e.side + ' border of ' + id,
        );
    }
  }
  return {
    scale,
    kinds: [...kinds],
    cards: onScreen('.react-flow__node-component'),
    groups: onScreen('.react-flow__node-summary'),
    problems,
  };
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
    const moving = await settle(root);
    if (moving.length > 0) return moving;
  }
  return ['Zoom out never became disabled after 20 presses'];
}

const HANDLES = `${DIAGRAM} .react-flow__handle`;

const handles = String.raw`(() => {
  const t = document.querySelector('.react-flow__viewport').style.transform;
  const scale = Number(/scale\(([^)]+)\)/.exec(t)[1]);
  return {
    scale,
    list: [...document.querySelectorAll(${JSON.stringify(HANDLES)})].map((h) => {
      const r = h.closest('.react-flow__node').getBoundingClientRect();
      const s = getComputedStyle(h);
      return {
        name: h.closest('.react-flow__node').dataset.id + ' ' + h.dataset.handleid,
        id: h.dataset.handleid,
        side: h.dataset.handlepos,
        shown: !h.classList.contains('lane-handle') && s.opacity !== '0' && s.visibility !== 'hidden',
        border: { left: r.left, right: r.right, top: r.top, bottom: r.bottom }[h.dataset.handlepos],
      };
    }),
  };
})()`;

async function drawnBox(nodeId) {
  const { node } = await page.send('DOM.describeNode', { nodeId, depth: 1 });
  const ids = [nodeId, ...(node.pseudoElements ?? []).map((p) => p.nodeId)];
  const quads = [];
  for (const id of ids) {
    const box = await page.send('DOM.getBoxModel', { nodeId: id });
    if (box?.model) quads.push(box.model.border);
  }
  const xs = quads.flatMap((q) => [q[0], q[2], q[4], q[6]]);
  const ys = quads.flatMap((q) => [q[1], q[3], q[5], q[7]]);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

async function dots() {
  const { scale, list } = await page.evaluate(handles);
  const { root } = await page.send('DOM.getDocument', { depth: -1 });
  const { nodeIds } = await page.send('DOM.querySelectorAll', {
    nodeId: root.nodeId,
    selector: HANDLES,
  });
  const problems = [];
  const seen = new Set();
  for (const [i, h] of list.entries()) {
    if (!h.shown) continue;
    seen.add(h.id);
    const b = await drawnBox(nodeIds[i]);
    const [width, height] = [(b.right - b.left) / scale, (b.bottom - b.top) / scale];
    const [from, to] =
      h.side === 'left' || h.side === 'right' ? [b.left, b.right] : [b.top, b.bottom];
    const off = ((from + to) / 2 - h.border) / scale;
    if (Math.abs(width - 8) > 0.5 || Math.abs(height - 8) > 0.5)
      problems.push(`the ${h.name} dot is ${width.toFixed(1)}×${height.toFixed(1)}px, not 8×8`);
    if (Math.abs(off) > 1)
      problems.push(`the ${h.name} dot's centre is ${off.toFixed(1)}px off the ${h.side} border`);
  }
  for (const id of ['in', 'out'])
    if (!seen.has(id)) problems.push(`no visible ${id} dot on any card`);
  return problems;
}

async function step(name, problems, detail) {
  await page.report(name, [...problems, ...page.takeErrors().map((e) => `console: ${e}`)], detail);
}

async function openAt(name, theme, width, height) {
  page.takeErrors();
  await page.resize(width, height);
  await page.open(`theme=${theme}`);
  if (await page.waitFor('!!window.smokePress')) return;
  await step(name, ['the smoke page did not load within 15s']);
  await page.finish();
}

async function showDiagram() {
  const problems = await page.evaluate(`window.smokePress('Diagram')`);
  return [...problems, ...(await settle())];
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

const press = (label) =>
  page.evaluate(
    `document.querySelector('${DIAGRAM} [aria-label=${JSON.stringify(label)}]')?.click()`,
  );

async function pan() {
  const from = await page.evaluate(`(() => {
    const r = document.querySelector('${DIAGRAM} .react-flow__pane').getBoundingClientRect();
    for (let y = r.top + 20; y < r.bottom - 20; y += 20)
      for (let x = r.left + 20; x < r.right - 20; x += 20)
        if (document.elementFromPoint(x, y)?.matches('.react-flow__pane, .react-flow__node-lane, .react-flow__node-lane *')) return { x, y };
    return null;
  })()`);
  if (!from) return ['no empty spot on the map to drag it by'];
  const still = (await page.evaluate(view)).join('\n');
  const drag = [
    ['mousePressed', from.x, from.y],
    ...[1, 2, 3, 4].map((i) => ['mouseMoved', from.x + 30 * i, from.y + 20 * i]),
    ['mouseReleased', from.x + 120, from.y + 80],
  ];
  for (const [type, x, y] of drag)
    await page.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
    });
  const moving = await settle();
  if (moving.length > 0) return moving;
  return (await page.evaluate(view)).join('\n') === still
    ? ['dragging the map did not move it']
    : [];
}

const near = (a, b) => {
  const [p, q] = [a, b].map((c) => /^(\S+) at ([^,]+),(.+)$/.exec(String(c)));
  if (!p || !q) return a === b;
  return p[1] === q[1] && Math.abs(p[2] - q[2]) <= 0.5 && Math.abs(p[3] - q[3]) <= 0.5;
};

const ROUTER_IN_VIEW = `(() => {
  const flow = document.querySelector('${DIAGRAM} .diagram-flow')?.getBoundingClientRect();
  const card = document.querySelector('${DIAGRAM} .react-flow__node[data-id="router"]')?.getBoundingClientRect();
  if (!flow || !card) return { flow: !!flow, card: !!card };
  return { flow: true, card: true, out: { left: flow.left - card.left, right: card.right - flow.right, top: flow.top - card.top, bottom: card.bottom - flow.bottom } };
})()`;

async function routerInView(when) {
  const r = await page.evaluate(ROUTER_IN_VIEW);
  if (!r.flow) return [`${when} there is no .diagram-flow`];
  if (!r.card) return [`${when} there is no Router card on the map`];
  return Object.entries(r.out)
    .filter(([, px]) => px > 0.5)
    .map(([side, px]) => `${when} Router's card is ${px.toFixed(1)}px past the ${side} of the map`);
}

async function fitBack(name, before) {
  const label = await page.evaluate(
    `[...document.querySelectorAll('${DIAGRAM} .react-flow__controls-button')].map((b) => b.getAttribute('aria-label')).find((l) => l?.toLowerCase() === 'fit view') ?? null`,
  );
  if (label === null) return [`no Fit view button on the map`];
  const moving = [];
  for (let i = 0; i < 2; i++) {
    await page.evaluate(
      `document.querySelector('${DIAGRAM} .react-flow__controls-zoomin').click()`,
    );
    moving.push(...(await settle()));
  }
  const panned = await pan();
  const moved = await page.evaluate(exactView);
  await press(label);
  moving.push(...(await settle()));
  const after = await page.evaluate(exactView);
  const zoom = Number(after[0].slice('zoom '.length));
  const differ = after.findIndex((c, i) => !near(c, before[i]));
  return [
    ...(label === 'Fit view' ? [] : [`the fit button is named "${label}", not "Fit view"`]),
    ...moving,
    ...panned,
    ...(moved.join('\n') === before.join('\n')
      ? ['Zoom in and the drag did not move the map']
      : []),
    ...(zoom <= 1 ? [] : [`Fit view left the zoom at ${zoom}, over 1`]),
    ...(differ === -1 && after.length === before.length
      ? []
      : [
          `${name}: after Fit view ${after[differ] ?? 'fewer cards'}, on opening ${before[differ] ?? 'fewer cards'}`,
        ]),
  ];
}

for (const theme of ['navy', 'sand']) {
  for (const [width, height] of [
    [1280, 800],
    [2000, 2200],
  ]) {
    const name = `${theme}-fit-${width}`;
    await openAt(name, theme, width, height);
    const opened = await showDiagram();
    const before = await page.evaluate(exactView);
    await step(name, [...opened, ...(await fitBack(name, before))], before[0]);
  }

  const framings = [];
  const openNode = [];
  for (let run = 1; run <= 3; run++) {
    await openAt(`${theme}-fit-open-node`, theme, 1280, 800);
    openNode.push(...(await showDiagram()));
    await press('Open Router');
    openNode.push(...(await settle()));
    const beside = await page.evaluate(
      `!!document.querySelector('section[aria-label^="Code of "]')`,
    );
    const framed = await page.evaluate(exactView);
    framings.push(framed);
    openNode.push(
      ...(beside ? [] : [`run ${run}: the code pane is not open beside the map`]),
      ...(await routerInView(`run ${run}, just after opening Router,`)),
      ...(await fitBack(`run ${run} with Router open`, framed)),
      ...(await routerInView(`run ${run}, after Fit view,`)),
    );
  }
  for (const [i, f] of framings.entries()) {
    const j = f.findIndex((c, k) => !near(c, framings[0][k]));
    if (j !== -1 || f.length !== framings[0].length)
      openNode.push(
        `opening Router in run ${i + 1} shows ${f[j] ?? 'fewer cards'}, in run 1 ${framings[0][j] ?? 'fewer cards'}`,
      );
  }
  await step(`${theme}-fit-open-node`, openNode, framings[0][0]);

  const views = [];
  const opened = [];
  for (let i = 0; i < 3; i++) {
    await openAt(`${theme}-first-view`, theme, 1280, 800);
    opened.push(...(await showDiagram()));
    views.push(await page.evaluate(view));
  }
  const drafts = await page.evaluate(`window.smokePress('The drafts to review and post')`);
  opened.push(...drafts, ...(await showDiagram()));
  views.push(await page.evaluate(view));
  await step(`${theme}-first-view`, [...opened, ...moved(views)], views[0][0]);

  await openAt(`${theme}-link-ends-opening`, theme, 1280, 800);
  const opened1280 = await showDiagram();
  const opening = await page.evaluate(linkEnds);
  await step(
    `${theme}-link-ends-opening`,
    [
      ...opened1280,
      ...(opening.cards > 0 ? [] : ['no card on screen']),
      ...(opening.groups > 0 ? [] : ['no collapsed group on screen']),
      ...opening.problems,
    ],
    `zoom ${opening.scale}: ${opening.kinds.join(', ')}`,
  );

  await page.evaluate(`document.querySelector('${DIAGRAM} .react-flow__controls-zoomin').click()`);
  const zoomMoving = await settle();
  const zoomed = await page.evaluate(linkEnds);
  await step(
    `${theme}-link-ends-zoom-in`,
    [
      ...zoomMoving,
      ...(zoomed.scale > opening.scale ? [] : [`Zoom in left the zoom at ${zoomed.scale}`]),
      ...zoomed.problems,
    ],
    `zoom ${zoomed.scale}: ${zoomed.kinds.join(', ')}`,
  );

  await openAt(`${theme}-link-ends-zoom-1`, theme, 2000, 2200);
  const shown = await showDiagram();
  const ends = await page.evaluate(linkEnds);
  await step(
    `${theme}-link-ends-zoom-1`,
    [
      ...shown,
      ...(ends.scale === 1 ? [] : [`the map opened at zoom ${ends.scale}, not 1`]),
      ...KINDS.filter((k) => !ends.kinds.includes(k)).map((k) => `the map has no ${k} link`),
      ...ends.problems,
      ...(await dots()),
    ],
    ends.kinds.join(', '),
  );

  await openAt(`${theme}-controls-diagram`, theme, 1280, 800);
  const split = await showDiagram();
  await pinLink('router → auth');
  await page.evaluate(`document.querySelector('.edge-tip button[aria-label^="Open "]')?.click()`);
  for (const width of [1024, 900]) {
    await page.resize(width, 800);
    const resized = await settle();
    const beside = await page.evaluate(
      `!!document.querySelector('section[aria-label^="Code of "]')`,
    );
    const c = await page.evaluate(controls(DIAGRAM));
    await step(`${theme}-controls-diagram-${width}`, [
      ...split,
      ...resized,
      ...(beside ? [] : ['the code pane is not open beside the map']),
      ...c.problems,
    ]);
  }

  for (const height of [800, 600]) {
    await openAt(`${theme}-controls-draft-${height}`, theme, 900, height);
    const shownDraft = await page.evaluate(`window.smokePress(${JSON.stringify(DRAFT_MAP)})`);
    await page.evaluate(
      `document.querySelector('.draft-diagram')?.scrollIntoView({ block: 'end' })`,
    );
    const draftMoving = await settle('.draft-diagram');
    const c = await page.evaluate(controls('.draft-diagram'));
    await step(`${theme}-controls-draft-${height}`, [
      ...shownDraft,
      ...draftMoving,
      ...(c.count === 5 ? [] : [`${c.count} zoom buttons on the draft's map, not 5`]),
      ...(c.more ? [] : ['no "more of the map" bar at the bottom of the draft\'s map']),
      ...c.problems,
      ...(await pressToZoomFloor('.draft-diagram')),
    ]);
  }
}

await page.finish();
