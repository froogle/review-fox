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
});
