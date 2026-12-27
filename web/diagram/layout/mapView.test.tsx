import { describe, expect, it } from 'vitest';

import { fdnNested } from '../../testing/diagramFixtures';
import {
  arrange,
  type Arranged,
  type Box,
  layoutDiagram,
  NODE_HEIGHT,
  NODE_WIDTH,
} from './diagramLayout';
import { collapsedGroups, compactMap, lodLevel, visibleMap } from './diagramLod';
import {
  detail,
  dropLayout,
  type FitTarget,
  fitTarget,
  initialDetail,
  MIN_FIT_ZOOM_GROUPED,
  MIN_FOCUS_ZOOM,
  reanchor,
} from './mapView';

const empty = { positions: {}, layers: {}, groups: {} };
const settledMap = async (layout = empty): Promise<Arranged> =>
  arrange(await layoutDiagram(fdnNested), layout);
// The map as DiagramCanvas draws it with these groups collapsed, moved by `shift`.
const unshifted = { x: 0, y: 0 };
const view = (settled: Arranged, collapsed: Set<string>, shift = unshifted) => {
  const compact = compactMap(settled, collapsed);
  return { settled, compact, visible: visibleMap(compact, collapsed, fdnNested.edges), shift };
};
const card = (a: Arranged, id: string) => {
  const n = a.nodes.find((m) => m.id === id);
  if (!n) throw new Error(`no card ${id}`);
  return n;
};
const groupBox = <G extends { id: string }>(groups: G[], id: string): G => {
  const g = groups.find((h) => h.id === id);
  if (!g) throw new Error(`no group ${id}`);
  return g;
};
const viewportOf = (t: FitTarget | null) => {
  if (!t || !('viewport' in t)) throw new Error('expected a viewport to fit');
  return t.viewport;
};
type Viewport = { x: number; y: number; zoom: number };
const drawnFocusBoxes = (
  s: Arranged,
  overrides: Record<string, boolean>,
  open: string,
  zoom: number,
  shift = unshifted,
) => {
  const openGroup = card(s, open).group ?? undefined;
  const collapsed = collapsedGroups(s.groups, lodLevel(zoom), overrides, openGroup);
  const compact = compactMap(s, collapsed);
  const visible = visibleMap(compact, collapsed, fdnNested.edges);
  const boxOf = (id: string): Box => {
    const shown = visible.rep.get(id) ?? id;
    const n = compact.nodes.find((m) => m.id === shown);
    const b = n
      ? { x: n.x, y: n.y, width: NODE_WIDTH, height: NODE_HEIGHT }
      : groupBox(visible.summaries, shown.replace(/^group:/, ''));
    return { x: b.x + shift.x, y: b.y + shift.y, width: b.width, height: b.height };
  };
  const ids = [
    open,
    ...fdnNested.edges
      .filter((e) => e.from === open || e.to === open)
      .map((e) => (e.from === open ? e.to : e.from)),
  ];
  const boxes = ids.map(boxOf);
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const all = {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
  return { open: boxOf(open), all, rep: visible.rep };
};
const screenRect = (b: Box, v: Viewport) => ({
  left: v.x + b.x * v.zoom,
  top: v.y + b.y * v.zoom,
  right: v.x + (b.x + b.width) * v.zoom,
  bottom: v.y + (b.y + b.height) * v.zoom,
});

describe('saving a drop (compact map to expanded layout)', () => {
  const shift = { x: 120, y: -40 };

  it('saves a card dropped where it is drawn at its expanded place, in its lane and group', async () => {
    const s = await settledMap();
    // Logistics UI collapsed: the lanes right of it move left, so the controllers are drawn elsewhere.
    const v = view(s, new Set(['logistics-ui']), shift);
    const drawn = card(v.compact, 'fdn-controller');
    const was = card(s, 'fdn-controller');
    expect(drawn.x).not.toBe(was.x);
    const out = dropLayout(v, empty, 'fdn-controller', {
      x: drawn.x + shift.x,
      y: drawn.y + shift.y,
    });
    expect(out.positions['fdn-controller']).toEqual({ x: was.x, y: was.y });
    expect(out.layers['fdn-controller']).toBe('controllers');
    expect(out.groups['fdn-controller']).toBe('fdn-ctrl');
    // Re-arranged with that layout, the expanded map has the card where it was.
    const again = await settledMap(out);
    expect(card(again, 'fdn-controller')).toMatchObject({ x: was.x, y: was.y });
  });

  it('keeps the move: dropped 50px lower on the compact map, saved 50px lower on the expanded one', async () => {
    const s = await settledMap();
    const v = view(s, new Set(['logistics-ui', 'shipping-services']), shift);
    const drawn = card(v.compact, 'fdn-controller');
    const out = dropLayout(v, empty, 'fdn-controller', {
      x: drawn.x + shift.x,
      y: drawn.y + 50 + shift.y,
    });
    const was = card(s, 'fdn-controller');
    expect(out.positions['fdn-controller']).toEqual({ x: was.x, y: was.y + 50 });
  });

  it('drops into a collapsed group drawn on screen, not into a group hidden inside it', async () => {
    const s = await settledMap();
    const v = view(s, new Set(['shipping-services']), shift);
    const box = groupBox(v.visible.summaries, 'shipping-services');
    const out = dropLayout(v, empty, 'fdn-controller', {
      x: box.x + shift.x + 10,
      y: box.y + shift.y + 10,
    });
    expect(out.layers['fdn-controller']).toBe('domain');
    expect(out.groups['fdn-controller']).toBe('shipping-services');
  });

  it('drops into the innermost open group under the card', async () => {
    const s = await settledMap();
    const v = view(s, new Set(['logistics-ui']), shift);
    const box = groupBox(v.compact.groups, 'shipco');
    const out = dropLayout(v, empty, 'fdn-controller', {
      x: box.x + shift.x + 4,
      y: box.y + shift.y + 4,
    });
    expect(out.groups['fdn-controller']).toBe('shipco');
  });

  it('takes a card out of its group when dropped in another lane clear of any group', async () => {
    const s = await settledMap();
    const v = view(s, new Set(['logistics-ui']), shift);
    const wui = card(v.compact, 'wui');
    const out = dropLayout(
      v,
      { positions: { other: { x: 1, y: 2 } }, layers: {}, groups: {} },
      'fdn-controller',
      {
        x: wui.x + shift.x,
        y: wui.y + 200 + shift.y,
      },
    );
    expect(out.layers['fdn-controller']).toBe('external');
    expect(out.groups['fdn-controller']).toBeNull();
    // The rest of the saved layout stays.
    expect(out.positions['other']).toEqual({ x: 1, y: 2 });
  });
});

describe('anchoring across a level of detail change', () => {
  it('keeps the point under the pointer on the same part of the group, an earlier shift included', async () => {
    const s = await settledMap();
    const open = compactMap(s, new Set());
    const closed = compactMap(s, new Set(['logistics-ui']));
    const shift = { x: 300, y: -80 };
    const before = groupBox(s.groups, 'logistics-ui');
    // The pointer, in flow coordinates (drawn with `shift`), on the middle of the group's label row.
    const at = { x: before.x + shift.x + before.width / 2, y: before.y + shift.y + 10 };
    const next = reanchor(open, closed, shift, at);
    const after = groupBox(closed.groups, 'logistics-ui');
    expect(after.x + next.x + after.width / 2).toBeCloseTo(at.x);
    expect(after.y + next.y + (10 / before.height) * after.height).toBeCloseTo(at.y);
  });

  it('round-trips: collapsing and expanding again under the same point gives the shift back', async () => {
    const s = await settledMap();
    const open = compactMap(s, new Set());
    const closed = compactMap(s, new Set(['fdn-show-page']));
    const idx = card(s, 'fdn-index-views');
    const at = { x: idx.x + 10, y: idx.y + 10 };
    const there = reanchor(open, closed, { x: 0, y: 0 }, at);
    const back = reanchor(closed, open, there, at);
    expect(back.x).toBeCloseTo(0);
    expect(back.y).toBeCloseTo(0);
  });

  it('keeps the shift when there is no point to keep (our own fit frames the reflow)', async () => {
    const s = await settledMap();
    const shift = { x: 5, y: 6 };
    expect(reanchor(s, compactMap(s, new Set(['logistics-ui'])), shift, null)).toBe(shift);
  });
});

describe('the fit target', () => {
  const wide = { width: 1600, height: 1000 };

  const opened = (s: Arranged, openNodeId: string, overrides: Record<string, boolean> = {}) => ({
    settled: s,
    overrides,
    openNodeId,
    shift: { x: 120, y: -40 },
    edges: fdnNested.edges,
  });

  it('frames an open node and its neighbours that fit: centred on their box, at zoom 1', async () => {
    const m = opened(await settledMap(), 'fdn-controller');
    const v = viewportOf(fitTarget(m, wide, MIN_FIT_ZOOM_GROUPED));
    const cardTopLefts = {
      'fdn-controller': { x: 622, y: 547.81 },
      'fdn-show-views': { x: 170, y: 84 },
      'fdn-show-details': { x: 944, y: 448.14 },
      'fdn-show-navigator': { x: 944, y: 528.14 },
    };
    const xs = Object.values(cardTopLefts).map((c) => c.x);
    const ys = Object.values(cardTopLefts).map((c) => c.y);
    const left = Math.min(...xs);
    const right = Math.max(...xs) + 208;
    const top = Math.min(...ys);
    const bottom = Math.max(...ys) + 64;
    expect(v.zoom).toBe(1);
    expect(v.x).toBeCloseTo(wide.width / 2 - ((left + right) / 2 + m.shift.x));
    expect(v.y).toBeCloseTo(wide.height / 2 - ((top + bottom) / 2 + m.shift.y));
  });

  const narrow = { width: 300, height: 400 };
  const expectOpenNodeCentredWhenNeighboursOverflow = (s: Arranged, open: string) => {
    const m = opened(s, open);
    const v = viewportOf(fitTarget(m, narrow, MIN_FIT_ZOOM_GROUPED));
    expect(v.zoom).toBe(MIN_FOCUS_ZOOM);
    const f = drawnFocusBoxes(s, {}, open, v.zoom, m.shift);
    const neighboursOverflow =
      f.all.width * v.zoom > narrow.width - 64 || f.all.height * v.zoom > narrow.height - 64;
    expect(neighboursOverflow).toBe(true);
    const box = screenRect(f.open, v);
    expect(box.left).toBeCloseTo(narrow.width - box.right);
    expect(box.top).toBeCloseTo(narrow.height - box.bottom);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.top).toBeGreaterThanOrEqual(0);
    return v;
  };

  it('centres the open node in a view too narrow for its neighbours, at the least focus zoom', async () => {
    expectOpenNodeCentredWhenNeighboursOverflow(await settledMap(), 'fdn-controller');
  });

  it('keeps the open node drawn as its own card, though its group would collapse at that zoom', async () => {
    const s = await settledMap();
    const v = expectOpenNodeCentredWhenNeighboursOverflow(s, 'fdn-show-details');
    expect(collapsedGroups(s.groups, lodLevel(v.zoom), {})).toContain('fdn-show');
  });

  it('frames an open node on a map without groups the same way: its neighbours at zoom 1, else it alone', () => {
    const node = (id: string, layer: string, x: number, y: number) => ({
      id,
      label: id,
      kind: 'service' as const,
      layer,
      files: [],
      changed: false,
      x,
      y,
    });
    const lane = (id: string, x: number) => ({ id, label: id, x, y: 0, width: 256, height: 900 });
    const m = {
      settled: {
        nodes: [
          node('caller', 'left', 24, 104),
          node('callee', 'left', 24, 504),
          node('open', 'right', 424, 304),
          node('apart', 'right', 424, 704),
        ],
        lanes: [lane('left', 0), lane('right', 400)],
        groups: [],
      },
      overrides: {},
      openNodeId: 'open',
      shift: { x: 10, y: 20 },
      edges: [
        { from: 'caller', to: 'open' },
        { from: 'open', to: 'callee' },
        { from: 'apart', to: 'callee' },
      ],
    };
    expect(viewportOf(fitTarget(m, wide, MIN_FIT_ZOOM_GROUPED))).toEqual({
      x: 800 - 338,
      y: 500 - 356,
      zoom: 1,
    });
    const v = viewportOf(fitTarget(m, narrow, MIN_FIT_ZOOM_GROUPED));
    expect(v.zoom).toBe(MIN_FOCUS_ZOOM);
    expect(v.x).toBeCloseTo(150 - 538 * MIN_FOCUS_ZOOM);
    expect(v.y).toBeCloseTo(200 - 356 * MIN_FOCUS_ZOOM);
  });

  it('frames the whole map when the open node is not on it', async () => {
    const s = await settledMap();
    const gone = fitTarget(opened(s, 'gone'), wide, MIN_FIT_ZOOM_GROUPED);
    const none = fitTarget({ ...opened(s, 'gone'), openNodeId: null }, wide, MIN_FIT_ZOOM_GROUPED);
    expect(viewportOf(gone)).toEqual(viewportOf(none));
  });

  it('frames a neighbour hidden in a collapsed group by that group, with the open node', async () => {
    const s = await settledMap();
    const overrides = { 'fdn-show': false };
    const m = opened(s, 'fdn-controller', overrides);
    const v = viewportOf(fitTarget(m, wide, MIN_FIT_ZOOM_GROUPED));
    const f = drawnFocusBoxes(s, overrides, 'fdn-controller', v.zoom, m.shift);
    expect(f.rep.get('fdn-show-details')).toBe('group:fdn-show');
    const box = screenRect(f.all, v);
    expect(box.left).toBeCloseTo(wide.width - box.right);
    expect(box.top).toBeCloseTo(wide.height - box.bottom);
  });

  it('frames the whole map at a viewport when nothing is open, moved with the shift', async () => {
    const s = await settledMap();
    const m = { settled: s, overrides: {}, openNodeId: null, edges: fdnNested.edges };
    const t = fitTarget({ ...m, shift: { x: 0, y: 0 } }, wide, MIN_FIT_ZOOM_GROUPED);
    expect(t && 'viewport' in t).toBe(true);
    const v = viewportOf(t);
    expect(v.zoom).toBeGreaterThanOrEqual(MIN_FIT_ZOOM_GROUPED);
    expect(v.zoom).toBeLessThanOrEqual(1);
    // Shifting the map 100px right moves the viewport 100px (at that zoom) left.
    const moved = viewportOf(
      fitTarget({ ...m, shift: { x: 100, y: 0 } }, wide, MIN_FIT_ZOOM_GROUPED),
    );
    expect(moved.zoom).toBe(v.zoom);
    expect(moved.x).toBeCloseTo(v.x - 100 * v.zoom);
  });

  it('zooms closer while the level of detail holds if the map drawn at that level fits; else from the top-left', async () => {
    const s = await settledMap();
    const m = {
      settled: s,
      overrides: {},
      openNodeId: null,
      shift: { x: 0, y: 0 },
      edges: fdnNested.edges,
    };
    const v = viewportOf(fitTarget(m, wide, MIN_FIT_ZOOM_GROUPED));
    // It stays below the zoom that opens the next level of groups.
    expect(lodLevel(v.zoom)).toBe(lodLevel(Math.max(MIN_FIT_ZOOM_GROUPED, v.zoom - 0.001)));
    // A small canvas can't fit it at the floor: framed from its first lane, at the padding.
    const small = viewportOf(fitTarget(m, { width: 400, height: 300 }, MIN_FIT_ZOOM_GROUPED));
    expect(small.zoom).toBe(MIN_FIT_ZOOM_GROUPED);
    const c = compactMap(s, collapsedGroups(s.groups, lodLevel(small.zoom), {}));
    expect(small.x).toBeCloseTo(32 - Math.min(...c.lanes.map((l) => l.x)) * small.zoom);
  });

  it('centres the map across a wide, short canvas it only overflows from top to bottom', async () => {
    const s = await settledMap();
    const m = {
      settled: s,
      overrides: {},
      openNodeId: null,
      shift: { x: 0, y: 0 },
      edges: fdnNested.edges,
    };
    const canvas = { width: 3000, height: 200 };
    const v = viewportOf(fitTarget(m, canvas, MIN_FIT_ZOOM_GROUPED));
    const c = compactMap(s, collapsedGroups(s.groups, lodLevel(v.zoom), {}));
    const left = Math.min(...c.lanes.map((l) => l.x));
    const right = Math.max(...c.lanes.map((l) => l.x + l.width));
    const top = Math.min(...c.lanes.map((l) => l.y));
    expect(v.x + left * v.zoom).toBeCloseTo(canvas.width - (v.x + right * v.zoom));
    expect(v.y).toBeCloseTo(32 - top * v.zoom);
  });

  it('has nothing to frame before the map has lanes', () => {
    expect(
      fitTarget(
        { settled: null, overrides: {}, openNodeId: null, shift: { x: 0, y: 0 }, edges: [] },
        wide,
        0.7,
      ),
    ).toBeNull();
  });
});

describe("level of detail and the user's overrides", () => {
  const start = detail(initialDetail(), { type: 'set', ids: ['logistics-ui'], expanded: false });

  it('forgets the overrides when the user zooms across a level', () => {
    const d = detail(start, { type: 'zoom', zoom: 0.4, byUser: true });
    expect(d).toEqual({ level: lodLevel(0.4), overrides: {} });
  });

  it('keeps them when our own fit zooms across a level, or the zoom stays within the level', () => {
    expect(detail(start, { type: 'zoom', zoom: 0.4, byUser: false })).toEqual({
      level: lodLevel(0.4),
      overrides: { 'logistics-ui': false },
    });
    expect(detail(start, { type: 'zoom', zoom: 0.95, byUser: true })).toBe(start);
  });

  it('expands or collapses groups by hand, on top of the others', () => {
    const d = detail(start, { type: 'set', ids: ['fdn-ctrl', 'shipco'], expanded: true });
    expect(d.overrides).toEqual({ 'logistics-ui': false, 'fdn-ctrl': true, shipco: true });
  });
});
