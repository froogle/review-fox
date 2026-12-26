import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aDraft, aDraftsApi, aReviewFocus, aRun, aSession } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';
import { SessionProviders } from '../testing/sessionProviders';
import { DraftsList } from './DraftsList';

const props = {
  hidden: false,
  session: aSession(),
  focus: aReviewFocus(),
  threads: null,
  onThreads: () => {},
};

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', async () => Response.json([]));
  vi.useFakeTimers({ now: new Date('2026-11-28T12:01:05.000Z'), toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('drafts list while the agents review', () => {
  it('shows each agent at work, with its state, time and tokens, until drafts arrive', () => {
    const { rerender } = render(<DraftsList {...props} drafts={aDraftsApi()} />, {
      wrapper: SessionProviders,
    });
    FakeEventSource.at(0).emit('runs', [
      aRun({ id: 1, name: 'Security', status: 'working', inputTokens: 12_000, outputTokens: 400 }),
      aRun({
        id: 2,
        agentKey: 'tests',
        name: 'Tests',
        status: 'done',
        verdict: 'clean',
        finishedAt: '2026-11-28T12:00:42.000Z',
      }),
      aRun({ id: 3, agentKey: 'style', name: 'Style', status: 'queued' }),
    ]);

    const progress = screen.getByRole('region', { name: 'Review progress' });
    expect(progress.querySelector('[data-fox="sniff"]')).not.toBeNull();
    expect(within(progress).getByRole('status').textContent).toContain('1 of 3 finished');
    expect(
      within(within(progress).getByRole('list', { name: 'Agents at work' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'SecurityWorking1:05 · 12.4k tokens',
      'TestsNo blockers0:42 · 0 tokens',
      'StyleQueued0 tokens',
    ]);

    rerender(<DraftsList {...props} drafts={{ ...aDraftsApi(), drafts: [aDraft()] }} />);
    expect(screen.queryByRole('region', { name: 'Review progress' })).toBeNull();
  });

  it('shows no progress once every agent has finished', () => {
    render(<DraftsList {...props} drafts={aDraftsApi()} />, { wrapper: SessionProviders });
    FakeEventSource.at(0).emit('runs', [aRun({ status: 'done', verdict: 'clean' })]);
    expect(screen.queryByRole('region', { name: 'Review progress' })).toBeNull();
  });
});

describe('drafts list when the review finishes', () => {
  const working = aRun({ id: 1, name: 'Security', status: 'working' });
  const map = aRun({ id: 2, agentKey: 'cartographer', name: 'Cartographer', status: 'working' });
  const done = (run: typeof working) => ({
    ...run,
    status: 'done' as const,
    finishedAt: '2026-11-28T12:01:00.000Z',
  });
  const finished = () => screen.queryByText(/^Review finished/);

  it('says so calmly once the agents seen running have all finished', () => {
    const drafts = { ...aDraftsApi(), drafts: [aDraft({ id: 1 }), aDraft({ id: 2 })] };
    render(<DraftsList {...props} drafts={drafts} />, { wrapper: SessionProviders });
    FakeEventSource.at(0).emit('runs', [working, map]);
    expect(finished()).toBeNull();

    FakeEventSource.at(0).emit('runs', [done(working), map]);
    expect(finished()).toBeNull();

    FakeEventSource.at(0).emit('runs', [done(working), done(map)]);
    expect(finished()?.textContent).toBe('Review finished: 2 drafts from 1 reviewer.');
    expect(finished()?.closest('[role="alert"], [role="status"]')).toBeNull();
    expect(document.querySelector('[data-fox="happy"]')).not.toBeNull();
  });

  const twoDrafts = () => ({
    ...aDraftsApi(),
    drafts: [aDraft({ id: 1 }), aDraft({ id: 2 })],
  });
  const notLoaded = () => ({ ...aDraftsApi(), loaded: false });

  it('says so for a review that had already finished when the session opened', () => {
    render(<DraftsList {...props} drafts={twoDrafts()} />, { wrapper: SessionProviders });
    expect(finished()).toBeNull();

    FakeEventSource.at(0).emit('runs', [done(working), done(map)]);
    expect(finished()?.textContent).toBe('Review finished: 2 drafts from 1 reviewer.');
  });

  it('waits for the drafts before saying how many there are', () => {
    const { rerender } = render(<DraftsList {...props} drafts={notLoaded()} />, {
      wrapper: SessionProviders,
    });
    FakeEventSource.at(0).emit('runs', [done(working), done(map)]);
    expect(finished()).toBeNull();
    expect(screen.queryByText(/0 drafts from/)).toBeNull();

    rerender(<DraftsList {...props} drafts={twoDrafts()} />);
    expect(finished()?.textContent).toBe('Review finished: 2 drafts from 1 reviewer.');
  });

  it('says nothing while the drafts could not be loaded', () => {
    const failed = { ...notLoaded(), loadError: 'Could not load the drafts' };
    const { rerender } = render(<DraftsList {...props} drafts={failed} />, {
      wrapper: SessionProviders,
    });
    FakeEventSource.at(0).emit('runs', [done(working), done(map)]);
    expect(finished()).toBeNull();

    rerender(<DraftsList {...props} drafts={twoDrafts()} />);
    expect(finished()?.textContent).toBe('Review finished: 2 drafts from 1 reviewer.');
  });

  it('says nothing until a reviewer other than the Cartographer has run', () => {
    render(<DraftsList {...props} drafts={twoDrafts()} />, { wrapper: SessionProviders });
    FakeEventSource.at(0).emit('runs', []);
    expect(finished()).toBeNull();

    FakeEventSource.at(0).emit('runs', [done(map)]);
    expect(finished()).toBeNull();

    FakeEventSource.at(0).emit('runs', [done(working), done(map)]);
    expect(finished()?.textContent).toBe('Review finished: 2 drafts from 1 reviewer.');
  });

  it('hides while an agent re-runs and says so again once it finishes', () => {
    render(<DraftsList {...props} drafts={twoDrafts()} />, { wrapper: SessionProviders });
    FakeEventSource.at(0).emit('runs', [done(working), done(map)]);
    expect(finished()).not.toBeNull();

    FakeEventSource.at(0).emit('runs', [{ ...working, status: 'queued' as const }, done(map)]);
    expect(finished()).toBeNull();

    FakeEventSource.at(0).emit('runs', [working, done(map)]);
    expect(finished()).toBeNull();

    FakeEventSource.at(0).emit('runs', [done(working), done(map)]);
    expect(finished()?.textContent).toBe('Review finished: 2 drafts from 1 reviewer.');
  });
});
