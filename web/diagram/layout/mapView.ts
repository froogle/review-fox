import type { DiagramEdge, DiagramLayout } from '../../api';
import { focusOf } from './diagramEdges';
import { type Arranged, type Box, cardBox, dropTarget } from './diagramLayout';
import {
  anchorShift,
  collapsedGroups,
  compactMap,
  lodLevel,
  summaryId,
  type VisibleMap,
  visibleMap,
  ZOOM_LEVELS,
} from './diagramLod';

// The map view: the decisions DiagramCanvas makes about the map as drawn, kept apart from React
// Flow so they can be tested together. The map is drawn at a level of detail (Detail), moved by
// `shift` so a reflow keeps what the user looked at in place (reanchor); a drop is saved as a
// layout change (dropLayout); and the view is framed on a fit target (fitTarget).

type Point = { x: number; y: number };

// Fit-to-view shows every node and the lane labels, with padding, but never smaller than this:
// a wide map (5+ lanes) would otherwise shrink to unreadable text, so it stays legible and the
// user pans (or zooms out with the controls).
export const MIN_FIT_ZOOM = 0.7;
// With groups the whole map may start further out: its top-level groups are then drawn collapsed
// (#35, diagramLod.ts), with labels sized for that zoom.
export const MIN_FIT_ZOOM_GROUPED = 0.45;
export const MIN_FOCUS_ZOOM = 0.65;
const FIT_PADDING_PX = 32;
export const FIT_PADDING = `${FIT_PADDING_PX}px`;

// Level of detail (#35): how many levels of groups the zoom opens, and the groups the user
// expanded (true) or collapsed (false) by hand. Those hold until the user zooms across a level;
// a zoom of our own (a fit) keeps them.
export interface Detail {
  level: number;
  overrides: Record<string, boolean>;
}
export type DetailAction =
  | { type: 'zoom'; zoom: number; byUser: boolean }
  | { type: 'set'; ids: string[]; expanded: boolean };
export const initialDetail = (): Detail => ({ level: lodLevel(1), overrides: {} });
export function detail(d: Detail, a: DetailAction): Detail {
  if (a.type === 'set')
    return {
      ...d,
      overrides: { ...d.overrides, ...Object.fromEntries(a.ids.map((id) => [id, a.expanded])) },
    };
  const level = lodLevel(a.zoom);
  if (level === d.level) return d;
  return { level, overrides: a.byUser ? {} : d.overrides };
}

// The shift added to every drawn position after the map reflowed from `prev` to `next`: what was
// at `at` (a flow position, shift included: under the pointer, or the middle of the view) stays on
// the same part of the same thing. `at` null (no reflow, or our own fit frames it) keeps the shift.
export function reanchor(
  prev: Arranged | null,
  next: Arranged | null,
  shift: Point,
  at: Point | null,
): Point {
  if (!prev || !next || !at) return shift;
  const d = anchorShift(prev, next, { x: at.x - shift.x, y: at.y - shift.y });
  return { x: shift.x + d.x, y: shift.y + d.y };
}

// The layout to save when card `id` is dropped at `position` (as drawn, shift included). The drop
// is judged against the map as drawn at this level of detail (`compact`), and only boxes on screen
// take it: an open group, or a collapsed one (not what's hidden in it). It is saved where it would
// be with every group open (`settled`): less the room collapsed groups gave back.
export function dropLayout(
  m: { settled: Arranged; compact: Arranged; visible: VisibleMap; shift: Point },
  layout: DiagramLayout,
  id: string,
  position: Point,
): DiagramLayout {
  const shown = new Set([...m.visible.groups, ...m.visible.summaries].map((g) => g.id));
  const at = { x: position.x - m.shift.x, y: position.y - m.shift.y };
  const drop = dropTarget(
    { ...m.compact, groups: m.compact.groups.filter((g) => shown.has(g.id)) },
    id,
    at,
  );
  const was = m.settled.nodes.find((n) => n.id === id);
  const is = m.compact.nodes.find((n) => n.id === id);
  if (!was || !is) throw new Error(`dropped card ${id} is not on the map`);
  return {
    positions: {
      ...layout.positions,
      [id]: { x: drop.position.x + was.x - is.x, y: drop.position.y + was.y - is.y },
    },
    layers: { ...layout.layers, [id]: drop.layer },
    groups: { ...layout.groups, [id]: drop.group },
  };
}

export type FitTarget = { viewport: { x: number; y: number; zoom: number } };

type FitInputs = {
  settled: Arranged | null;
  overrides: Record<string, boolean>;
  openNodeId: string | null;
  shift: Point;
  edges: DiagramEdge[];
  rep?: Map<string, string> | undefined;
};

export function fitTarget(
  m: FitInputs,
  view: { width: number; height: number },
  floor: number,
): FitTarget | null {
  const focus = focusFit(m, view);
  if (focus) return focus;
  const fit = wholeMapFit(m, view, floor);
  if (!fit) return null;
  const { b, zoom } = fit;
  const pad = FIT_PADDING_PX;
  const along = (room: number, start: number, length: number) =>
    (length * zoom > room - 2 * pad ? pad : (room - length * zoom) / 2) - start * zoom;
  return {
    viewport: { x: along(view.width, b.x, b.width), y: along(view.height, b.y, b.height), zoom },
  };
}

export function fittedHeight(m: FitInputs, width: number, floor: number): number | null {
  const fit = wholeMapFit(m, { width, height: Infinity }, floor);
  return fit && Math.ceil(fit.b.height * fit.zoom + 2 * FIT_PADDING_PX);
}

function wholeMapFit(
  m: FitInputs,
  view: { width: number; height: number },
  floor: number,
): { b: Box; zoom: number } | null {
  const full = m.settled;
  if (!full || full.lanes.length === 0) return null;
  const pad = FIT_PADDING_PX;
  const fitsIn = (b: Box) =>
    Math.min((view.width - 2 * pad) / b.width, (view.height - 2 * pad) / b.height, 1);
  const first = Math.max(fitsIn(lanesBox(full)), floor);
  const level = lodLevel(first);
  const c = lanesBox(compactMap(full, collapsedGroups(full.groups, level, m.overrides)));
  const b = { ...c, x: c.x + m.shift.x, y: c.y + m.shift.y };
  const zoom = Math.max(first, Math.min(fitsIn(b), (ZOOM_LEVELS[level] ?? Infinity) - 0.01));
  return { b, zoom };
}

function focusFit(m: FitInputs, view: { width: number; height: number }): FitTarget | null {
  const full = m.settled;
  const framed = focusOf(m.edges, m.openNodeId);
  if (!full || !framed || m.openNodeId === null) return null;
  const open = m.openNodeId;
  const openGroup = full.nodes.find((n) => n.id === open)?.group;
  const boxesAt = (level: number) => {
    const collapsed = collapsedGroups(full.groups, level, m.overrides, openGroup);
    const compact = compactMap(full, collapsed);
    const { rep, summaries } = visibleMap(compact, collapsed, m.edges);
    const drawn = [
      ...compact.nodes.map((n) => ({ id: n.id, ...cardBox(n) })),
      ...summaries.map((g) => ({ ...g, id: summaryId(g.id) })),
    ];
    const boxOf = (id: string): Box[] =>
      drawn
        .filter((d) => d.id === (rep.get(id) ?? id))
        .map((d) => ({ x: d.x + m.shift.x, y: d.y + m.shift.y, width: d.width, height: d.height }));
    return { open: boxOf(open), all: [...framed].flatMap(boxOf) };
  };
  const pad = FIT_PADDING_PX;
  const fitsIn = (b: Box) =>
    Math.min((view.width - 2 * pad) / b.width, (view.height - 2 * pad) / b.height, 1);
  const unfolded = spanOf(boxesAt(ZOOM_LEVELS.length).all);
  const first = Math.max(fitsIn(unfolded), MIN_FOCUS_ZOOM);
  const level = lodLevel(first);
  const at = boxesAt(level);
  if (at.open.length === 0) return null;
  const all = spanOf(at.all);
  const zoom = Math.max(first, Math.min(fitsIn(all), (ZOOM_LEVELS[level] ?? Infinity) - 0.01));
  const b = fitsIn(all) >= zoom ? all : spanOf(at.open);
  return {
    viewport: {
      x: view.width / 2 - (b.x + b.width / 2) * zoom,
      y: view.height / 2 - (b.y + b.height / 2) * zoom,
      zoom,
    },
  };
}

function spanOf(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
}

// The box the lanes span (they run the map's full height and take in everything on it).
function lanesBox(m: Arranged): Box {
  const x = Math.min(...m.lanes.map((l) => l.x));
  const y = Math.min(...m.lanes.map((l) => l.y));
  return {
    x,
    y,
    width: Math.max(...m.lanes.map((l) => l.x + l.width)) - x,
    height: Math.max(...m.lanes.map((l) => l.y + l.height)) - y,
  };
}
