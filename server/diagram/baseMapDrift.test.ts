import { describe, expect, it } from 'vitest';

import type { ChangedPath } from '../git/diff';
import { carryForward } from './baseMapDrift';
import type { Diagram } from './diagram';

const added = (path: string): ChangedPath => ({ path, oldPath: null, status: 'added' });
const modified = (path: string): ChangedPath => ({ path, oldPath: null, status: 'modified' });
const deleted = (path: string): ChangedPath => ({ path, oldPath: null, status: 'deleted' });
const renamed = (oldPath: string, path: string): ChangedPath => ({
  path,
  oldPath,
  status: 'renamed',
});

function mapOf(filesByComponent: Record<string, string[]>): Diagram {
  return {
    layers: [{ id: 'server', label: 'Server' }],
    groups: [],
    nodes: Object.entries(filesByComponent).map(([id, files]) => ({
      id,
      label: id,
      kind: 'service',
      layer: 'server',
      files,
      changed: false,
    })),
    edges: [],
  };
}

const shop = mapOf({
  orders: ['src/orders.ts', 'src/orderTotals.ts', 'src/money.ts'],
  billing: ['src/billing.ts', 'src/money.ts'],
  build: ['vite.config.ts'],
});

const linkedShop: Diagram = {
  ...mapOf({
    orders: ['src/orders.ts', 'src/orderTotals.ts'],
    billing: ['src/billing.ts'],
    stripe: [],
  }),
  edges: [
    {
      from: 'orders',
      to: 'billing',
      sites: [
        { file: 'src/orders.ts', line: 3 },
        { file: 'src/orderTotals.ts', line: 8 },
      ],
    },
    { from: 'billing', to: 'stripe', sites: [{ file: 'src/billing.ts', line: 5 }] },
    { from: 'orders', to: 'stripe' },
  ],
};

const filesByComponent = (graph: Diagram) =>
  Object.fromEntries(graph.nodes.map((node) => [node.id, node.files]));

const driftOf = (graph: Diagram, changedPaths: ChangedPath[]) =>
  carryForward(graph, changedPaths).drift;

describe('carryForward', () => {
  it('finds no drift when nothing changed', () => {
    expect(driftOf(shop, [])).toEqual({ components: [], newFiles: [] });
  });

  it('marks a component once, however many of its files were changed or deleted', () => {
    const drift = driftOf(shop, [modified('src/orders.ts'), deleted('src/orderTotals.ts')]);

    expect(drift).toEqual({ components: ['orders'], newFiles: [] });
  });

  it('marks every component that lists a changed file', () => {
    const drift = driftOf(shop, [modified('src/money.ts')]);

    expect(drift).toEqual({ components: ['orders', 'billing'], newFiles: [] });
  });

  it.each(['src/app', 'src/app/'])('marks a component whose folder %s holds the file', (folder) => {
    const map = mapOf({ app: [folder], orders: ['src/orders.ts'] });

    const drift = driftOf(map, [added('src/app/pages/home.ts')]);

    expect(drift).toEqual({ components: ['app'], newFiles: [] });
  });

  it('does not take a file for part of a folder whose name only starts the same', () => {
    const map = mapOf({ app: ['src/app'], application: ['src/application.ts'] });

    const drift = driftOf(map, [modified('src/application.ts')]);

    expect(drift).toEqual({ components: ['application'], newFiles: [] });
  });

  it.each(['src/refunds.ts', 'src/refunds.css', 'web/docs/DocsPage.tsx'])(
    'lists %s, a new source file that is on no component',
    (path) => {
      expect(driftOf(shop, [added(path)])).toEqual({ components: [], newFiles: [path] });
    },
  );

  it.each([
    'src/refunds.test.ts',
    'spec/factories/refunds.rb',
    'packages/api/tests/refundHelpers.ts',
    'docs/refunds.html',
    'README.md',
    '.github/CODEOWNERS',
    'eslint.config.js',
    'package.json',
    'src/refunds.png',
    'src/refunds.svg',
    'src/refunds.jpg',
    'src/refunds.jpeg',
    'src/refunds.gif',
    'src/refunds.webp',
    'src/refunds.ico',
  ])('does not list %s, a new file the map leaves out by design', (path) => {
    expect(driftOf(shop, [added(path)])).toEqual({ components: [], newFiles: [] });
  });

  it('marks a component that lists a changed config file', () => {
    const drift = driftOf(shop, [modified('vite.config.ts')]);

    expect(drift).toEqual({ components: ['build'], newFiles: [] });
  });

  it('ignores a modified file that is on no component', () => {
    expect(driftOf(shop, [modified('src/logger.ts')])).toEqual({ components: [], newFiles: [] });
  });

  it('marks the component that lists the old path of a renamed file', () => {
    const drift = driftOf(shop, [renamed('src/billing.ts', 'src/invoices.ts')]);

    expect(drift).toEqual({ components: ['billing'], newFiles: [] });
  });

  it('lists a renamed file under its new path', () => {
    const { graph } = carryForward(linkedShop, [renamed('src/billing.ts', 'src/invoices.ts')]);

    expect(filesByComponent(graph)).toEqual({
      orders: ['src/orders.ts', 'src/orderTotals.ts'],
      billing: ['src/invoices.ts'],
      stripe: [],
    });
  });

  it('takes a deleted file off a component that still has another', () => {
    const { graph } = carryForward(linkedShop, [deleted('src/orderTotals.ts')]);

    expect(filesByComponent(graph)).toEqual({
      orders: ['src/orders.ts'],
      billing: ['src/billing.ts'],
      stripe: [],
    });
  });

  it('drops a component whose files are all deleted, with its links, but not one that never had files', () => {
    const { graph } = carryForward(linkedShop, [deleted('src/billing.ts')]);

    expect(filesByComponent(graph)).toEqual({
      orders: ['src/orders.ts', 'src/orderTotals.ts'],
      stripe: [],
    });
    expect(graph.edges).toEqual([{ from: 'orders', to: 'stripe' }]);
  });

  it('does not mark a component it dropped', () => {
    const drift = driftOf(linkedShop, [deleted('src/billing.ts'), modified('src/orders.ts')]);

    expect(drift).toEqual({ components: ['orders'], newFiles: [] });
  });

  it('drops the call sites in a changed file, and keeps the link and its other sites', () => {
    const { graph } = carryForward(linkedShop, [
      modified('src/orders.ts'),
      modified('src/billing.ts'),
    ]);

    expect(graph.edges).toEqual([
      { from: 'orders', to: 'billing', sites: [{ file: 'src/orderTotals.ts', line: 8 }] },
      { from: 'billing', to: 'stripe' },
      { from: 'orders', to: 'stripe' },
    ]);
  });

  it('drops the call sites on both sides of a rename', () => {
    const { graph } = carryForward(linkedShop, [renamed('src/orders.ts', 'src/orderTotals.ts')]);

    expect(graph.edges[0]).toEqual({ from: 'orders', to: 'billing' });
  });

  it('leaves the map it was given as it was', () => {
    const before = structuredClone(linkedShop);

    carryForward(linkedShop, [
      renamed('src/orders.ts', 'src/checkout.ts'),
      deleted('src/billing.ts'),
    ]);

    expect(linkedShop).toEqual(before);
  });
});
