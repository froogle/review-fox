import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import { SessionView } from './session/SessionView';
import { aSession } from './testing/builders';

// #43: a small centred "© 2026, Peter Wright · GitHub" credit at the bottom of the session's left rail and of the home screen.
vi.mock('./code/DiffEditor', () => ({
  DiffEditor: () => <div />,
  CodeEditor: () => <div />,
}));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', async (url: string) => {
    if (['/api/repos', '/api/sessions', '/api/sessions/1/files'].includes(url))
      return Response.json([]);
    return new Response('not found', { status: 404 });
  });
});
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

describe('credit (#43)', () => {
  it('shows at the end of the session rail', () => {
    renderSession();
    const rail = screen.getByRole('navigation', { name: 'Session' });
    expect(within(rail).getByText(/© 2026, Peter Wright/)).toBe(rail.lastElementChild);
    const credit = rail.lastElementChild;
    if (!(credit instanceof HTMLElement)) throw new TypeError('the rail ends without an element');
    const link = within(credit).getByRole('link', { name: 'GitHub' });
    expect(link.getAttribute('href')).toBe('https://github.com/froogle/review-fox');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('shows on the home screen', async () => {
    render(<App />);
    expect(await screen.findByText(/© 2026, Peter Wright/)).toBeTruthy();
  });
});
