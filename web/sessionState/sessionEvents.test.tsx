import { render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aRun } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';
import { SessionEventsProvider, useAgentsRunning, useSessionEvents } from './sessionEvents';

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

describe('session events', () => {
  it('share one stream between everything that reads them', () => {
    const Runs = (): ReactNode => <p>{useSessionEvents().runs?.length ?? 'no'} runs</p>;
    const Running = (): ReactNode => <p>{useAgentsRunning() ? 'running' : 'idle'}</p>;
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

  it('need their provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs the error too
    expect(() => renderHook(() => useSessionEvents())).toThrow(
      'useSessionEvents needs a SessionEventsProvider',
    );
    vi.restoreAllMocks();
  });
});
