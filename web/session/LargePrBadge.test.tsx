import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { aSession } from '../testing/builders';
import { SessionView } from './SessionView';

const session = aSession();
const renderSession = () =>
  render(
    <SessionView
      session={session}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
    />,
  );

function stubSize(size: object) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/sessions/1/size') return Response.json(size);
      if (url === '/api/sessions/1/files') return Response.json([]);
      return new Response('not found', { status: 404 });
    }),
  );
}

describe('large PR badge', () => {
  it('shows when the PR is over the threshold', async () => {
    stubSize({ changedLines: 5200, threshold: 3000, large: true, excluded: ['package-lock.json'] });
    renderSession();

    const badge = await screen.findByText('Large PR');
    expect(badge.getAttribute('title')).toMatch(
      /review quality may degrade.*5200 changed lines.*3000/,
    );
  });

  it('is absent for a normal-sized PR', async () => {
    stubSize({ changedLines: 40, threshold: 3000, large: false, excluded: [] });
    renderSession();

    await screen.findByRole('list', { name: 'Changed files' });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/large PR/i)).toBeNull();
  });
});
