import { act, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aRun } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';
import { SessionEventsProvider, useReviewStillRunning, useSessionEvents } from './sessionEvents';

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('session events', () => {
  it('share one stream between everything that reads them', () => {
    const Runs = (): ReactNode => <p>{useSessionEvents().runs?.length ?? 'no'} runs</p>;
    const Running = (): ReactNode => <p>{useReviewStillRunning() ? 'running' : 'idle'}</p>;
    render(
      <SessionEventsProvider sessionId={3}>
        <Runs />
        <Running />
      </SessionEventsProvider>,
    );
    expect(screen.getByText('no runs')).toBeTruthy();
    expect(screen.getByText('idle')).toBeTruthy();

    FakeEventSource.at(0).emit('runs', [aRun()]);

    expect(screen.getByText('1 runs')).toBeTruthy();
    expect(screen.getByText('running')).toBeTruthy();
    expect(FakeEventSource.instances.map((es) => es.url)).toEqual(['/api/sessions/3/events']);
  });

  it.each([
    ['cartographer', false],
    ['follow-up', true],
  ])('with only the %s working, review still running is %s', (agentKey, expected) => {
    const { result } = renderHook(() => useReviewStillRunning(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <SessionEventsProvider sessionId={3}>{children}</SessionEventsProvider>
      ),
    });

    FakeEventSource.at(0).emit('runs', [aRun({ agentKey })]);

    expect(result.current).toBe(expected);
  });

  it('counts every reconnect once its snapshot arrives', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSessionEvents(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <SessionEventsProvider sessionId={3}>{children}</SessionEventsProvider>
      ),
    });
    const first = FakeEventSource.at(0);
    first.emit('runs', [aRun()]);
    expect(result.current.reopened).toBe(0);

    first.emit('run', aRun({ status: 'done' }));
    first.emit('transcript', {
      runId: 1,
      agentKey: 'security',
      seq: 1,
      entry: { kind: 'text', text: 'hi' },
    });
    expect(result.current.reopened).toBe(0);

    first.readyState = 0;
    first.emit('error', null);
    expect(result.current.reopened).toBe(0);
    first.readyState = 1;
    first.emit('runs', [aRun({ status: 'done' })]);
    expect(result.current.reopened).toBe(1);
    expect(FakeEventSource.instances).toHaveLength(1);

    first.abortByBrowser();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(result.current.reopened).toBe(1);
    const second = FakeEventSource.at(1);
    second.emit('runs', [aRun({ status: 'done' })]);
    expect(result.current.reopened).toBe(2);

    second.emit('run', aRun({ status: 'done' }));
    second.emit('transcript', {
      runId: 1,
      agentKey: 'security',
      seq: 2,
      entry: { kind: 'text', text: 'again' },
    });
    expect(result.current.reopened).toBe(2);
  });

  it('need their provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs the error too
    expect(() => renderHook(() => useSessionEvents())).toThrow(
      'useSessionEvents needs a SessionEventsProvider',
    );
    vi.restoreAllMocks();
  });
});
