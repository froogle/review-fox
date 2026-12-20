import { describe, expect, it } from 'vitest';

import type { DiagramEdge } from '../../api';
import { diagramEdges } from './diagramEdges';
import {
  type Box,
  boxesOverlap,
  type Lane,
  NODE_HEIGHT,
  NODE_WIDTH,
  type PlacedNode,
} from './diagramLayout';
import type { VisibleMap } from './diagramLod';
import { bezierAt, clearLabels, mapBoxes, textScale } from './edgeLabels';

const card = (id: string, layer: string, x: number, y: number, group?: string): PlacedNode => ({
  id,
  label: id,
  kind: 'service',
  files: [],
  changed: true,
  layer,
  x,
  y,
  ...(group !== undefined && { group }),
});

const visible = (nodes: PlacedNode[], groups: VisibleMap['groups'] = []): VisibleMap => ({
  nodes,
  groups,
  summaries: [],
  edges: [],
  rep: new Map(),
});

const labelsOf = (links: DiagramEdge[], map: VisibleMap, focus: string | null = null, scale = 1) =>
  Object.fromEntries(
    clearLabels(diagramEdges(links, map.nodes, focus), mapBoxes(map), focus !== null, scale).map(
      (e) => [`${e.source}>${e.target}`, e.label],
    ),
  );

const LABEL_HEIGHT = 16;
const handleOut = (n: PlacedNode) => ({ x: n.x + NODE_WIDTH, y: n.y + NODE_HEIGHT / 2 });
const handleIn = (n: PlacedNode) => ({ x: n.x, y: n.y + NODE_HEIGHT / 2 });

function drawnLabels(links: DiagramEdge[], map: VisibleMap, lanes: Lane[] = []): Map<string, Box> {
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const out = new Map<string, Box>();
  const edges = clearLabels(diagramEdges(links, map.nodes, null), mapBoxes(map, lanes), false, 1);
  for (const e of edges) {
    const [from, to] = [byId.get(e.source), byId.get(e.target)];
    if (!from || !to || typeof e.label !== 'string') continue;
    const t = typeof e.data?.['labelT'] === 'number' ? e.data['labelT'] : 0.5;
    const at = bezierAt(handleOut(from), handleIn(to), t);
    const width = e.label.length * 6 + 8;
    out.set(`${e.source}>${e.target}`, {
      x: at.x - width / 2,
      y: at.y - LABEL_HEIGHT / 2,
      width,
      height: LABEL_HEIGHT,
    });
  }
  return out;
}

const line = (x: number, y: number, width: number, height: number): Box => ({
  x,
  y,
  width,
  height,
});

describe('edge labels that would cover each other or a box', () => {
  const left = 0;
  const right = NODE_WIDTH + 200;

  it('keeps the first of two labels drawn on the same spot, and both when apart', () => {
    const map = visible([
      card('a', 'l', left, 0),
      card('b', 'r', right, 0),
      card('c', 'l', left, 4),
      card('d', 'r', right, 4),
      card('e', 'l', left, 300),
      card('f', 'r', right, 300),
    ]);
    const links = [
      { from: 'a', to: 'b', label: 'start/stop' },
      { from: 'c', to: 'd', label: 'memoize provider' },
      { from: 'e', to: 'f', label: 'read runs' },
    ];
    expect(labelsOf(links, map)).toEqual({
      'a>b': 'start/stop',
      'c>d': undefined,
      'e>f': 'read runs',
    });
  });

  it('makes room for labels as large as the zoomed-out map draws them', () => {
    const map = visible([
      card('a', 'l', left, 0),
      card('b', 'r', right, 0),
      card('c', 'l', left, 30),
      card('d', 'r', right, 30),
    ]);
    const links = [
      { from: 'a', to: 'b', label: 'start/stop' },
      { from: 'c', to: 'd', label: 'read runs' },
    ];
    expect(labelsOf(links, map, null, 1)).toEqual({ 'a>b': 'start/stop', 'c>d': 'read runs' });
    expect(labelsOf(links, map, null, 2)).toEqual({ 'a>b': 'start/stop', 'c>d': undefined });
  });

  it('draws map text larger as the map zooms out, so it stays readable, up to twice its size', () => {
    expect(textScale(1)).toBe(1);
    expect(textScale(0.9)).toBe(1);
    expect(textScale(0.6)).toBeCloseTo(1.5);
    expect(textScale(0.45)).toBe(2);
    expect(textScale(0.2)).toBe(2);
  });

  it('hides a label over a box, its own ends included, or a group title', () => {
    const between = (left + NODE_WIDTH + right) / 2;
    const map = visible(
      [
        card('a', 'l', left, 0),
        card('b', 'r', right, 0),
        card('m', 'm', between - NODE_WIDTH / 2, -10),
        card('y', 'l', left, 200),
        card('z', 'r', right, 200),
        card('c', 'l', left, 400),
        card('d', 'r', right, 400),
        card('e', 'l', left + 100, 800),
        card('f', 'r', right, 800),
      ],
      [
        {
          id: 'g',
          label: 'Group',
          layer: 'm',
          x: between - 20,
          y: 400 + NODE_HEIGHT / 2 - 10,
          width: 200,
          height: 120,
        },
      ],
    );
    const links = [
      { from: 'a', to: 'b', label: 'over a box' },
      { from: 'y', to: 'z', label: 'clear' },
      { from: 'c', to: 'd', label: 'over a group title' },
      { from: 'e', to: 'f', label: 'runs into both ends' },
    ];
    expect(labelsOf(links, map)).toEqual({
      'a>b': undefined,
      'y>z': 'clear',
      'c>d': undefined,
      'e>f': undefined,
    });
  });

  it('shows a focused box’s labels over other boxes, moved apart along their links', () => {
    const between = (left + NODE_WIDTH + right) / 2;
    const map = visible([
      card('a', 'l', left, 0),
      card('b', 'r', right, 0),
      card('c', 'r', right, 4),
      card('m', 'm', between - NODE_WIDTH / 2, -10),
    ]);
    const links = [
      { from: 'a', to: 'b', label: 'calls' },
      { from: 'a', to: 'c', label: 'calls too' },
    ];
    expect(labelsOf(links, map, 'a')).toEqual({ 'a>b': 'calls', 'a>c': 'calls too' });
  });

  it("moves a label along its link, off a lane's separator", () => {
    const map = visible([card('a', 'l', left, 0), card('b', 'r', right, 0)]);
    const lanes: Lane[] = [
      { id: 'l', label: 'Left', x: -24, y: -80, width: 332, height: 400 },
      { id: 'r', label: 'Right', x: 308, y: -80, width: 332, height: 400 },
    ];
    const label = drawnLabels([{ from: 'a', to: 'b', label: 'start runs' }], map, lanes).get('a>b');
    expect(label).toBeDefined();
    expect(label && boxesOverlap(label, line(307, -80, 2, 400))).toBe(false);
  });

  it("moves a label off a group's border", () => {
    const map = visible(
      [card('a', 'l', left, 100), card('b', 'r', right, 100, 'g')],
      [{ id: 'g', label: 'Group', layer: 'r', x: 300, y: 40, width: 340, height: 200 }],
    );
    const label = drawnLabels([{ from: 'a', to: 'b', label: 'drafts' }], map).get('a>b');
    expect(label).toBeDefined();
    expect(label && boxesOverlap(label, line(299, 40, 2, 200))).toBe(false);
  });

  it("keeps two crossing links' labels, each off the other's line", () => {
    const map = visible([
      card('a', 'l', left, 0),
      card('b', 'r', right, 240),
      card('c', 'l', left, 240),
      card('d', 'r', right, 0),
    ]);
    const labels = drawnLabels(
      [
        { from: 'a', to: 'b', label: 'sessions' },
        { from: 'c', to: 'd', label: 'drafts' },
      ],
      map,
    );
    const ab = labels.get('a>b');
    const cd = labels.get('c>d');
    expect(ab && cd && boxesOverlap(ab, cd)).toBe(false);
    const crosses = (box: Box | undefined, from: PlacedNode, to: PlacedNode) =>
      Array.from({ length: 41 }, (_, i) => bezierAt(handleOut(from), handleIn(to), i / 40)).some(
        (p) =>
          box && p.x > box.x && p.x < box.x + box.width && p.y > box.y && p.y < box.y + box.height,
      );
    const [a, b, c, d] = map.nodes;
    expect(a && b && c && d && [crosses(ab, c, d), crosses(cd, a, b)]).toEqual([false, false]);
  });
});
