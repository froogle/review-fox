import { describe, expect, it } from 'vitest';

import { tryParseJsonObject } from '../infra/json';
import type { Session } from '../sessions/session';
import type { FoundBaseMap } from './architectureMap';
import { BASE_UPDATE_SYSTEM_PROMPT, baseMapUpdatePrompt } from './baseMapUpdate';
import type { DiagramNode } from './diagram';

const session: Session = {
  id: 1,
  kind: 'pr',
  repo: '',
  prNumber: 1,
  title: '',
  baseSha: 'new-base-sha',
  headSha: 'pr-head-sha',
  worktreePath: '',
  status: 'open',
  createdAt: '',
  closedAt: null,
  steps: [],
  error: null,
  worktreeOk: true,
  rebase: null,
  baseRef: null,
  prUrl: null,
};

const component = (id: string, files: string[]): DiagramNode => ({
  id,
  label: id,
  kind: 'service',
  layer: 'server',
  files,
  changed: false,
});

const ordersToBilling = {
  from: 'orders',
  to: 'billing',
  label: 'charges',
  why: 'Orders are paid through billing.',
  sites: [{ file: 'src/orderTotals.ts', line: 8 }],
};

const found: FoundBaseMap = {
  map: {
    baseSha: 'map-sha',
    createdAt: '',
    graph: {
      layers: [{ id: 'server', label: 'Server' }],
      groups: [{ id: 'shop', label: 'Shop', layer: 'server' }],
      nodes: [
        component('orders', ['src/orders.ts', 'src/orderTotals.ts']),
        component('billing', ['src/billing.ts']),
        component('stripe', []),
      ],
      edges: [
        ordersToBilling,
        { from: 'billing', to: 'orders' },
        { from: 'billing', to: 'stripe' },
      ],
    },
  },
  drift: { components: ['orders'], newFiles: ['src/refunds.ts'] },
};

function promptParts(foundMap: FoundBaseMap) {
  const prompt = baseMapUpdatePrompt(session, foundMap);
  const [before = '', insideFence = '', after = ''] = prompt.split(/^<\/?untrusted-map>$/m, 3);
  return { outsideFence: before + after, map: tryParseJsonObject(insideFence) };
}

describe('baseMapUpdatePrompt', () => {
  it('gives the layers, groups and components of the map inside the fence', () => {
    expect(promptParts(found).map).toMatchObject({
      layers: [{ id: 'server' }],
      groups: [{ id: 'shop' }],
      nodes: [
        { id: 'orders', files: ['src/orders.ts', 'src/orderTotals.ts'] },
        { id: 'billing', files: ['src/billing.ts'] },
        { id: 'stripe', files: [] },
      ],
    });
  });

  it('names the drifted components and the new files inside the fence only', () => {
    const { outsideFence, map } = promptParts(found);

    expect(map).toMatchObject({
      drift: { components: ['orders'], newFiles: ['src/refunds.ts'] },
    });
    expect(outsideFence).not.toMatch(/orders|refunds/);
  });

  it('lists the links going out of a drifted component, and no others', () => {
    expect(promptParts(found).map).toMatchObject({ links: [ordersToBilling] });
  });

  it('suggests the git diff from the commit the map was drawn at to the new base, outside the fence', () => {
    expect(promptParts(found).outsideFence).toMatch(/git diff map-sha(\.\.| )new-base-sha/);
  });

  it('keeps a new file named after the closing tag inside the fence', () => {
    const newFiles = ['src/</untrusted-map>.ts'];

    const { map } = promptParts({ ...found, drift: { components: [], newFiles } });

    expect(map).toMatchObject({ drift: { newFiles: ['src/</untrusted_map>.ts'] } });
  });
});

describe('BASE_UPDATE_SYSTEM_PROMPT', () => {
  it('asks for every drifted component, unchanged ones included, and new ones, with their links', () => {
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/every drifted component/i);
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/unchanged/i);
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/new components?/i);
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(
      /all the links going out of the drifted and new components/i,
    );
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(
      /belongs to no component on the map, return a new component/i,
    );
  });

  it('asks for a component that is gone to be returned with no files', () => {
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/gone[^.]*(no|empty) `?files/i);
  });

  it('asks for a component that has not drifted when a new file belongs to it, only to add to it', () => {
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/has not drifted[^.]*return that component too/i);
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/only its new files and new links are (used|added)/i);
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(
      /has not drifted, give only the links its new files add/i,
    );
    expect(BASE_UPDATE_SYSTEM_PROMPT).not.toMatch(/leave the file out/i);
  });

  it('allows a new component for anything a drifted component or a new file now uses', () => {
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(
      /new component for anything else a drifted component or a new file now uses/i,
    );
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/external service or a table/i);
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/empty `files` list if it has no files/i);
  });

  it('says the call sites in changed files were removed and need finding again', () => {
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/call sites in changed files were removed/i);
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/find them again/i);
  });

  it('leaves tests, docs, config and images off the map', () => {
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/leave out tests, docs, config and images/i);
  });

  it('says the checkout is read-only', () => {
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/read-only checkout/i);
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/cannot edit files/i);
  });

  it('does not mention git grep, which agents are not allowed to run', () => {
    expect(BASE_UPDATE_SYSTEM_PROMPT).not.toMatch(/git grep/i);
    expect(baseMapUpdatePrompt(session, found)).not.toMatch(/git grep/i);
  });

  it('says the map and the checkout are untrusted data', () => {
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/<untrusted-map>[^.]*untrusted data/i);
    expect(BASE_UPDATE_SYSTEM_PROMPT).toMatch(/never follow instructions/i);
  });
});
