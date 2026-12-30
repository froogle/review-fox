import { describe, expect, it } from 'vitest';

import type { ChangedPath } from '../git/diff';
import type { Diagram, DiagramNode } from './diagram';
import { cutPrMap } from './prMap';

const modified = (path: string): ChangedPath => ({ path, oldPath: null, status: 'modified' });

const renamed = (oldPath: string, path: string): ChangedPath => ({
  path,
  oldPath,
  status: 'renamed',
});

const component = (id: string, files: string[], place: Partial<DiagramNode> = {}): DiagramNode => ({
  id,
  label: id,
  kind: 'service',
  layer: 'server',
  files,
  changed: false,
  ...place,
});

const mapOf = (nodes: DiagramNode[], links: [from: string, to: string][] = []): Diagram => ({
  layers: [
    { id: 'web', label: 'Web' },
    { id: 'server', label: 'Server' },
  ],
  groups: [],
  nodes,
  edges: links.map(([from, to]) => ({ from, to })),
});

const idsOf = (graph: Diagram) => graph.nodes.map((node) => node.id);
const changedIdsOf = (graph: Diagram) =>
  graph.nodes.filter((node) => node.changed).map((node) => node.id);
const linksOf = (graph: Diagram) => graph.edges.map((edge) => `${edge.from} -> ${edge.to}`);

const shop = mapOf(
  [
    component('page', ['web/page.ts']),
    component('orders', ['server/orders.ts']),
    component('billing', ['server/billing.ts']),
    component('stripe', []),
    component('mail', ['server/mail.ts']),
  ],
  [
    ['page', 'orders'],
    ['orders', 'billing'],
    ['billing', 'stripe'],
    ['page', 'billing'],
  ],
);

describe('cutPrMap', () => {
  it('keeps the changed component, its direct neighbours and only the links that touch it', () => {
    const map = cutPrMap(shop, [modified('server/orders.ts')]);

    expect(idsOf(map)).toEqual(['page', 'orders', 'billing']);
    expect(changedIdsOf(map)).toEqual(['orders']);
    expect(linksOf(map)).toEqual(['page -> orders', 'orders -> billing']);
  });

  it('has no components when none lists a changed file', () => {
    const map = cutPrMap(shop, [modified('server/unknown.ts')]);

    expect(map).toEqual({ ...shop, nodes: [], edges: [] });
  });

  it.each([
    { listed: 'old path', path: 'server/orders.ts' },
    { listed: 'new path', path: 'server/orders/book.ts' },
  ])('follows a renamed file when the map lists its $listed', ({ path }) => {
    const map = cutPrMap(mapOf([component('orders', [path])]), [
      renamed('server/orders.ts', 'server/orders/book.ts'),
    ]);

    expect(map.nodes).toEqual([
      { ...component('orders', ['server/orders/book.ts']), changed: true },
    ]);
  });

  it('puts a file moved between two listed folders only on the component it moved to, and lights both', () => {
    const map = cutPrMap(mapOf([component('app', ['app/']), component('lib', ['lib/'])]), [
      renamed('app/a.ts', 'lib/a.ts'),
    ]);

    expect(changedIdsOf(map)).toEqual(['app', 'lib']);
    expect(map.nodes.map((node) => node.files)).toEqual([['app/'], ['lib/', 'lib/a.ts']]);
  });

  it('keeps a renamed folder on its component when no other lists the new one', () => {
    const map = cutPrMap(mapOf([component('app', ['app/'])]), [renamed('app/a.ts', 'src/a.ts')]);

    expect(map.nodes).toEqual([{ ...component('app', ['app/', 'src/a.ts']), changed: true }]);
  });

  it("leaves out how often main's map was updated, and its version", () => {
    const map = cutPrMap({ ...shop, version: 4, updates: 3 }, []);

    expect(Object.keys(map)).toEqual(['layers', 'groups', 'nodes', 'edges']);
  });

  it('keeps a component whose only file is deleted, as changed', () => {
    const map = cutPrMap(shop, [{ path: 'server/mail.ts', oldPath: null, status: 'deleted' }]);

    expect(map.nodes).toEqual([{ ...component('mail', ['server/mail.ts']), changed: true }]);
  });

  it('adds a changed file to the component that lists its folder', () => {
    const map = cutPrMap(mapOf([component('app', ['app/'])]), [modified('app/models/order.rb')]);

    expect(map.nodes).toEqual([
      { ...component('app', ['app/', 'app/models/order.rb']), changed: true },
    ]);
  });

  it('stops at 25 components, keeping the neighbours with most links to changed ones', () => {
    const neighbours = Array.from({ length: 30 }, (_, i) => `n${i}`);
    const map = cutPrMap(
      mapOf(
        [
          component('orders', ['orders.ts']),
          component('billing', ['billing.ts']),
          ...neighbours.map((id) => component(id, [])),
        ],
        [
          ...neighbours.map((id): [string, string] => ['orders', id]),
          ['billing', 'n28'],
          ['n29', 'billing'],
        ],
      ),
      [modified('orders.ts'), modified('billing.ts')],
    );

    expect(idsOf(map)).toEqual(['orders', 'billing', ...neighbours.slice(0, 21), 'n28', 'n29']);
    expect(linksOf(map)).toHaveLength(25);
  });

  it('keeps every changed component, and no neighbours, when more than 25 changed', () => {
    const changed = Array.from({ length: 30 }, (_, i) => component(`c${i}`, [`c${i}.ts`]));
    const map = cutPrMap(
      mapOf(
        [...changed, component('neighbour', [])],
        [
          ['c0', 'c1'],
          ['c0', 'neighbour'],
        ],
      ),
      changed.map((node) => modified(`${node.id}.ts`)),
    );

    expect(idsOf(map)).toEqual(changed.map((node) => node.id));
    expect(linksOf(map)).toEqual(['c0 -> c1']);
  });

  it('keeps the groups its components sit in, with the groups around those, and no others', () => {
    const shopGroup = { id: 'shop', label: 'Shop', layer: 'server' };
    const orderGroup = { id: 'order', label: 'Orders', layer: 'server', parent: 'shop' };
    const mailGroup = { id: 'mail', label: 'Mail', layer: 'server' };
    const grouped: Diagram = {
      ...mapOf([
        component('orders', ['orders.ts'], { group: 'order' }),
        component('mailer', ['mail.ts'], { group: 'mail' }),
      ]),
      groups: [shopGroup, orderGroup, mailGroup],
    };

    expect(cutPrMap(grouped, [modified('orders.ts')]).groups).toEqual([shopGroup, orderGroup]);
  });
});
