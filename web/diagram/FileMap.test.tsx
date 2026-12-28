import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { DiagramNode } from '../api';
import { fdnLayered } from '../testing/diagramFixtures';
import { warmMap } from '../testing/warmMap';
import { FileMap } from './FileMap';

const badge =
  'packs/logistics_ui/app/components/logistics_ui/freight_delivery_notes/parcel_status_badge.rb';
const labels = [
  'ParcelStatusBadge',
  'FDN Parcels Table',
  'Carrier Parcel & Submissions',
  'Locales (i18n)',
];

const nodeLabelled = (label: string): DiagramNode => {
  const node = fdnLayered.nodes.find((n) => n.label === label);
  if (!node) throw new Error(`no node ${label}`);
  return node;
};

const drawMap = async (onExpand?: (node: DiagramNode) => void) => {
  render(
    <FileMap
      graph={fdnLayered}
      file={badge}
      findings={new Map()}
      onOpenNode={() => {}}
      onOpenSite={() => {}}
      onOpenFinding={() => {}}
      canOpen={() => true}
      onExpand={onExpand}
    />,
  );
  const map = screen.getByRole('region', { name: `Map around ${badge}` });
  await within(map).findByText('ParcelStatusBadge', {}, { timeout: 5000 });
  return within(map);
};

beforeAll(async () => {
  await warmMap();
}, 15_000);

describe('FileMap', () => {
  it('gives each box an Expand button that hands that box to onExpand', async () => {
    const onExpand = vi.fn();
    const map = await drawMap(onExpand);

    for (const label of labels)
      expect(map.getByRole('button', { name: `Expand neighbours of ${label}` })).toBeTruthy();
    fireEvent.click(map.getByRole('button', { name: 'Expand neighbours of FDN Parcels Table' }));
    expect(onExpand.mock.calls).toEqual([[nodeLabelled('FDN Parcels Table')]]);
  }, 15_000);

  it('draws the boxes and their Open buttons with no Expand button when onExpand is not given', async () => {
    const map = await drawMap();

    for (const label of labels) {
      expect(map.getByText(label)).toBeTruthy();
      expect(map.getByRole('button', { name: `Open ${label}` })).toBeTruthy();
    }
    expect(map.queryAllByRole('button', { name: /^Expand neighbours of / })).toEqual([]);
  }, 15_000);
});
