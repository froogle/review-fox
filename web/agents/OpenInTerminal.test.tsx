import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aDraftsApi, aRebase, aRun, aSession } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';
import { SessionProviders } from '../testing/sessionProviders';
import { AgentSidebar } from './AgentSidebar';

// "Open in terminal" on agent cards when agents run in hc terminals (spec §6.8).

const run = aRun();
const renderSidebar = () =>
  render(<AgentSidebar session={aSession()} drafts={aDraftsApi()} rebase={aRebase()} />, {
    wrapper: SessionProviders,
  });

let terminals = true;
let runnerStatus = 200;
let openResponse: () => Response | Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  terminals = true;
  runnerStatus = 200;
  openResponse = () => Response.json({ command: 'hc attach review-7-security' });
  vi.stubGlobal('EventSource', FakeEventSource);
  fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/runner')
      return Response.json({ terminals, fallback: null }, { status: runnerStatus });
    if (url === '/api/sessions/1/agents/security/terminal') return openResponse();
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});

async function card(r = run) {
  renderSidebar();
  FakeEventSource.at(-1).emit('runs', [r]);
  return screen.getByRole('article', { name: 'Security' });
}

describe('Open in terminal', () => {
  it('attaches a terminal to a running agent and shows the command', async () => {
    const c = await card();
    await userEvent.click(await within(c).findByRole('button', { name: 'Open in terminal' }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/agents/security/terminal',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(await within(c).findByText('hc attach review-7-security')).toBeTruthy();
    // Clicking the button doesn't toggle the card's detail view.
    expect(c.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the error and the command to run by hand when no terminal could be opened', async () => {
    openResponse = () =>
      Response.json(
        {
          error: 'Could not open a terminal: spawn ENOENT',
          command: 'hc attach review-7-security',
        },
        { status: 502 },
      );
    const c = await card();
    await userEvent.click(await within(c).findByRole('button', { name: 'Open in terminal' }));
    const alert = await within(c).findByRole('alert');
    expect(alert.textContent).toContain('spawn ENOENT');
    expect(alert.textContent).toContain('hc attach review-7-security');
  });

  it('shows no "Opened" while a retry after a failure is still trying', async () => {
    openResponse = () =>
      Response.json(
        {
          error: 'Could not open a terminal: spawn ENOENT',
          command: 'hc attach review-7-security',
        },
        { status: 502 },
      );
    const c = await card();
    const button = await within(c).findByRole('button', { name: 'Open in terminal' });
    await userEvent.click(button);
    expect((await within(c).findByRole('alert')).textContent).toContain('Run it yourself');

    let answer: (r: Response) => void = () => {};
    openResponse = () => new Promise((resolve) => (answer = resolve));
    await userEvent.click(button);
    expect(within(c).queryByText(/Opened/)).toBeNull();
    expect(within(c).queryByRole('alert')).toBeNull();

    await act(async () => answer(Response.json({ command: 'hc attach review-7-security' })));
    const opened = await within(c).findByText(/Opened\. Or run/);
    expect(opened.textContent).toContain('hc attach review-7-security');
  });

  it('shows the error, not "Opened", when a retry after a success fails', async () => {
    const c = await card();
    const button = await within(c).findByRole('button', { name: 'Open in terminal' });
    await userEvent.click(button);
    expect(await within(c).findByText(/Opened\. Or run/)).toBeTruthy();

    let answer: (r: Response) => void = () => {};
    openResponse = () => new Promise((resolve) => (answer = resolve));
    await userEvent.click(button);
    expect(within(c).queryByText(/Opened/)).toBeNull();

    await act(async () =>
      answer(Response.json({ error: 'Could not open a terminal: spawn ENOENT' }, { status: 502 })),
    );
    expect((await within(c).findByRole('alert')).textContent).toContain('spawn ENOENT');
    expect(within(c).queryByText(/Opened/)).toBeNull();
  });

  it('is not offered with the CLI backend, or once the agent has finished', async () => {
    terminals = false;
    const c = await card();
    await act(async () => {});
    expect(within(c).queryByRole('button', { name: 'Open in terminal' })).toBeNull();
    cleanup();

    terminals = true;
    const done = await card({ ...run, status: 'done', verdict: 'clean' });
    await act(async () => {});
    expect(within(done).queryByRole('button', { name: 'Open in terminal' })).toBeNull();
  });

  it('stays hidden, and says nothing, when the runner request fails', async () => {
    runnerStatus = 500;
    const c = await card();
    await act(async () => {});
    expect(within(c).queryByRole('button', { name: 'Open in terminal' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Headless agents/)).toBeNull();
  });

  it('asks the server about its runner once, however many agents are working', async () => {
    renderSidebar();
    FakeEventSource.at(-1).emit('runs', [
      run,
      { ...run, id: run.id + 1, agentKey: 'performance', name: 'Performance' },
    ]);
    expect(await screen.findAllByRole('button', { name: 'Open in terminal' })).toHaveLength(2);
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/runner')).toHaveLength(1);
  });
});
