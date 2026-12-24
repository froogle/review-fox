import { describe, expect, it } from 'vitest';

import { withBaseSites } from './callSites';
import type { Diagram, DiagramEdge } from './diagram';

const map = (edges: DiagramEdge[]): Diagram => ({
  layers: [{ id: 'app', label: 'App' }],
  groups: [{ id: 'core', label: 'Core', layer: 'app' }],
  nodes: [
    {
      id: 'a',
      label: 'A',
      kind: 'service',
      layer: 'app',
      group: 'core',
      files: ['a.ts'],
      changed: true,
    },
    { id: 'b', label: 'B', kind: 'model', layer: 'app', files: ['b.ts'], changed: false },
  ],
  edges,
});

const baseSites = [{ file: 'a.ts', line: 3 }];

describe('withBaseSites', () => {
  it('gives a link with no sites the sites of the same link in the base map', () => {
    const slice = map([{ from: 'a', to: 'b' }]);
    const base = map([{ from: 'a', to: 'b', sites: baseSites }]);

    expect(withBaseSites(slice, base).edges).toEqual([{ from: 'a', to: 'b', sites: baseSites }]);
  });

  it('keeps exactly the sites a link already has', () => {
    const own = [{ file: 'a.ts', line: 9 }];
    const slice = map([{ from: 'a', to: 'b', sites: own }]);
    const base = map([{ from: 'a', to: 'b', sites: baseSites }]);

    expect(withBaseSites(slice, base).edges).toEqual([{ from: 'a', to: 'b', sites: own }]);
  });

  it('does not take sites from the reverse link', () => {
    const slice = map([{ from: 'a', to: 'b' }]);
    const base = map([{ from: 'b', to: 'a', sites: baseSites }]);

    expect(withBaseSites(slice, base).edges).toEqual([{ from: 'a', to: 'b' }]);
  });

  it('leaves a link with no match in the base map without a sites field', () => {
    const slice = map([{ from: 'a', to: 'b' }]);
    const base = map([]);

    const [edge] = withBaseSites(slice, base).edges;
    expect(edge).not.toHaveProperty('sites');
  });

  it('leaves a link without a sites field when the base link has none', () => {
    const slice = map([{ from: 'a', to: 'b' }]);
    const base = map([{ from: 'a', to: 'b', label: 'reads' }]);

    const [edge] = withBaseSites(slice, base).edges;
    expect(edge).not.toHaveProperty('sites');
  });

  it('changes nothing else in the map', () => {
    const slice = map([{ from: 'a', to: 'b', label: 'reads', why: 'A shows B.' }]);
    const base = map([{ from: 'a', to: 'b', label: 'other', why: 'Other.', sites: baseSites }]);

    const { edges, ...rest } = withBaseSites(slice, base);
    const { edges: _sliceEdges, ...sliceRest } = slice;
    expect(rest).toEqual(sliceRest);
    expect(edges).toEqual([
      { from: 'a', to: 'b', label: 'reads', why: 'A shows B.', sites: baseSites },
    ]);
  });
});
