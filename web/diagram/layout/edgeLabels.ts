import type { MapEdge } from './diagramEdges';
import { type Box, boxesOverlap, cardBox, GROUP_HEADER, type Lane } from './diagramLayout';
import { summaryId, type VisibleMap } from './diagramLod';

const CHAR_WIDTH = 6;
const LABEL_PAD = 8;
const LABEL_HEIGHT = 16;
const READABLE_AT = 0.9;
export const MAX_TEXT_SCALE = 2;
const CURVATURE = 0.25;
const ALONG = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.15, 0.85];
const LINE_SAMPLES = 40;
const RULE = 2;

export const textScale = (zoom: number): number =>
  Math.min(MAX_TEXT_SCALE, Math.max(1, READABLE_AT / zoom));

export interface Point {
  x: number;
  y: number;
}

export interface MapBoxes {
  ends: Map<string, Box>;
  obstacles: Box[];
}

const rule = (x: number, y: number, width: number, height: number): Box => ({
  x: x - RULE / 2,
  y: y - RULE / 2,
  width: width + RULE,
  height: height + RULE,
});

export function mapBoxes(visible: VisibleMap | null, lanes: Lane[] = []): MapBoxes {
  const cards = (visible?.nodes ?? []).map((n) => ({ id: n.id, ...cardBox(n) }));
  const summaries = (visible?.summaries ?? []).map((g) => ({
    id: summaryId(g.id),
    x: g.x,
    y: g.y,
    width: g.width,
    height: g.height,
  }));
  const groups = visible?.groups ?? [];
  const groupHeads = groups.map((g) => ({ x: g.x, y: g.y, width: g.width, height: GROUP_HEADER }));
  const groupSides = groups.flatMap((g) => [
    rule(g.x, g.y, 0, g.height),
    rule(g.x + g.width, g.y, 0, g.height),
    rule(g.x, g.y + g.height, g.width, 0),
  ]);
  const separators = lanes.slice(1).map((l) => rule(l.x, l.y, 0, l.height));
  const ends = [...cards, ...summaries];
  return {
    ends: new Map(ends.map((b) => [b.id, b])),
    obstacles: [...ends, ...groupHeads, ...groupSides, ...separators],
  };
}

const rightSide = (handle: string | null | undefined) => handle === 'out' || handle === 'back-in';

const handlePoint = (box: Box, handle: string | null | undefined): Point => ({
  x: rightSide(handle) ? box.x + box.width : box.x,
  y: box.y + box.height / 2,
});

const controlOffset = (from: Point, to: Point) =>
  to.x >= from.x ? 0.5 * (to.x - from.x) : CURVATURE * 25 * Math.sqrt(from.x - to.x);

export function bezierAt(from: Point, to: Point, t: number): Point {
  const offset = controlOffset(from, to);
  const u = 1 - t;
  const [w0, w1, w2, w3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return {
    x: w0 * from.x + w1 * (from.x + offset) + w2 * (to.x - offset) + w3 * to.x,
    y: (w0 + w1) * from.y + (w2 + w3) * to.y,
  };
}

interface Link {
  edge: MapEdge;
  from: Point;
  to: Point;
  curved: boolean;
}

const isCurved = (edge: MapEdge) => edge.type === undefined;

function linkOf(edge: MapEdge, ends: Map<string, Box>): Link | null {
  const from = ends.get(edge.source);
  const to = ends.get(edge.target);
  if (!from || !to) return null;
  return {
    edge,
    from: handlePoint(from, edge.sourceHandle),
    to: handlePoint(to, edge.targetHandle),
    curved: isCurved(edge),
  };
}

const pointAt = (link: Link, t: number): Point =>
  link.curved
    ? bezierAt(link.from, link.to, t)
    : { x: (link.from.x + link.to.x) / 2, y: (link.from.y + link.to.y) / 2 };

const linePoints = (link: Link): Point[] =>
  link.curved
    ? Array.from({ length: LINE_SAMPLES + 1 }, (_, i) =>
        bezierAt(link.from, link.to, i / LINE_SAMPLES),
      )
    : [];

const holds = (box: Box, p: Point) =>
  p.x > box.x && p.x < box.x + box.width && p.y > box.y && p.y < box.y + box.height;

function labelBox(at: Point, text: string, scale: number): Box {
  const width = (text.length * CHAR_WIDTH + LABEL_PAD) * scale;
  const height = LABEL_HEIGHT * scale;
  return { x: at.x - width / 2, y: at.y - height / 2, width, height };
}

export function clearLabels(
  edges: MapEdge[],
  boxes: MapBoxes,
  focused: boolean,
  scale: number,
): MapEdge[] {
  const links = edges.map((e) => linkOf(e, boxes.ends));
  const lines = links.map((l) => (l ? linePoints(l) : []));
  const taken: Box[] = [];
  return edges.map((e, i) => {
    const link = links[i];
    if (!link || typeof e.label !== 'string' || e.label === '') return e;
    const text = e.label;
    const others = focused ? [] : boxes.obstacles;
    const free = (t: number) => {
      const at = labelBox(pointAt(link, t), text, scale);
      return [...taken, ...others].some((b) => boxesOverlap(at, b)) ? null : at;
    };
    const offLines = (t: number) => {
      const at = free(t);
      return (
        at !== null && lines.every((points, j) => j === i || points.every((p) => !holds(at, p)))
      );
    };
    const along = link.curved ? ALONG : [0.5];
    const t = along.find(offLines) ?? along.find((u) => free(u) !== null);
    const at = t === undefined ? null : free(t);
    if (t === undefined || !at) return { ...e, label: undefined };
    taken.push(at);
    return link.curved ? { ...e, type: 'placed', data: { ...e.data, labelT: t } } : e;
  });
}
