import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aDraft } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';
import { SessionProviders } from '../testing/sessionProviders';
import { useDrafts } from './draftQueue';

let answers: Promise<Response>[];

function held() {
  let resolve = (_: Response) => {};
  answers.push(new Promise<Response>((r) => (resolve = r)));
  return (body: object, status = 200) =>
    act(async () => {
      resolve(Response.json(body, { status }));
      await new Promise((r) => setTimeout(r, 0));
    });
}

beforeEach(() => {
  answers = [];
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === '/api/sessions/1/drafts'
        ? (answers.shift() ?? new Response('none held', { status: 500 }))
        : new Response('not found', { status: 404 }),
    ),
  );
});

const renderDrafts = () => renderHook(() => useDrafts(1), { wrapper: SessionProviders });

describe('useDrafts', () => {
  it('reports loaded once the drafts arrive', async () => {
    const answer = held();
    const { result } = renderDrafts();
    expect(result.current.loaded).toBe(false);

    await answer([aDraft()]);

    expect(result.current.loaded).toBe(true);
    expect(result.current.drafts).toHaveLength(1);
  });

  it('stays not loaded after a failed first load, until a reload succeeds', async () => {
    const fail = held();
    const { result } = renderDrafts();
    await fail({ error: 'database is locked' }, 500);

    expect(result.current.loaded).toBe(false);
    expect(result.current.loadError).toBeTruthy();

    const answer = held();
    act(() => result.current.reload());
    await answer([]);

    expect(result.current.loaded).toBe(true);
    expect(result.current.loadError).toBeNull();
  });

  it('stays loaded when a later reload fails', async () => {
    const answer = held();
    const { result } = renderDrafts();
    await answer([aDraft()]);

    const fail = held();
    act(() => result.current.reload());
    await fail({ error: 'database is locked' }, 500);

    expect(result.current.loadError).toBeTruthy();
    expect(result.current.loaded).toBe(true);
  });
});
