import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { NewCommitsBanner } from './NewCommitsBanner';

function stubRemoteHead(body: { headSha: string; changed: boolean }) {
  const fetchMock = vi.fn(async (url: string) =>
    url === '/api/sessions/1/remote-head'
      ? Response.json(body)
      : new Response('not found', { status: 404 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function returnToTab(event: 'focus' | 'visibilitychange') {
  await act(async () => {
    if (event === 'focus') window.dispatchEvent(new Event('focus'));
    else document.dispatchEvent(new Event('visibilitychange'));
  });
}

const renderBanner = () =>
  render(<NewCommitsBanner sessionId={1} onRebase={() => {}} rebasing={false} />);

describe('NewCommitsBanner', () => {
  it('shows the banner after returning to the tab when the PR head has moved', async () => {
    const fetchMock = stubRemoteHead({ headSha: 'f'.repeat(40), changed: true });
    renderBanner();
    expect(fetchMock).not.toHaveBeenCalled();

    await returnToTab('visibilitychange');

    const banner = await screen.findByRole('status');
    expect(banner.textContent).toContain('PR has new commits');
    expect(banner.querySelector('[data-fox="perk"]')).not.toBeNull();
    expect(banner.textContent).toContain('fffffff');
  });

  it('checks on window focus too, and shows nothing when the head is unchanged', async () => {
    const fetchMock = stubRemoteHead({ headSha: 'h'.repeat(40), changed: false });
    renderBanner();

    await returnToTab('focus');

    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/1/remote-head', undefined);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
