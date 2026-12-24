import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { usePoll } from './usePoll';

interface Ask {
  url: string;
  answer: (r: Response) => void;
}

function stubServer() {
  const asks: Ask[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (url: string) =>
        new Promise<Response>((answer) => {
          asks.push({ url, answer });
        }),
    ),
  );
  const reply = (r: Response) => act(async () => asks.at(-1)?.answer(r));
  return { asks, reply };
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function poll(url: string | null, onData: (d: string) => void = vi.fn()) {
  return renderHook((props) => usePoll(props.url, props.onData), {
    initialProps: { url, onData },
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

it('sends the first GET 300ms after the url is set, not before', async () => {
  const { asks } = stubServer();
  poll('/api/sessions/s1');
  await wait(299);
  expect(asks).toHaveLength(0);
  await wait(1);
  expect(asks.map((a) => a.url)).toEqual(['/api/sessions/s1']);
});

it('polls again 300ms after each reply, one request at a time', async () => {
  const { asks, reply } = stubServer();
  const onData = vi.fn();
  poll('/api/sessions/s1', onData);
  await wait(300);
  await wait(1000);
  expect(asks).toHaveLength(1);
  await reply(Response.json('a'));
  expect(onData).toHaveBeenLastCalledWith('a');
  await wait(299);
  expect(asks).toHaveLength(1);
  await wait(1);
  expect(asks).toHaveLength(2);
  await reply(Response.json('b'));
  await wait(300);
  expect(asks).toHaveLength(3);
});

it('keeps polling while re-rendered with a new onData every 100ms, and gives the data to the latest one', async () => {
  const { asks, reply } = stubServer();
  const first = vi.fn();
  const { rerender } = poll('/api/sessions/s1', first);
  let latest = first;
  const renderEvery100ms = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await wait(100);
      latest = vi.fn();
      rerender({ url: '/api/sessions/s1', onData: latest });
    }
  };
  await renderEvery100ms(3);
  expect(asks).toHaveLength(1);
  await renderEvery100ms(5);
  expect(asks).toHaveLength(1);
  await reply(Response.json('a'));
  expect(latest).toHaveBeenCalledWith('a');
  expect(first).not.toHaveBeenCalled();
  await renderEvery100ms(3);
  expect(asks).toHaveLength(2);
});

it('returns the error of a failed poll and polls again', async () => {
  const { asks, reply } = stubServer();
  const { result } = poll('/api/sessions/s1');
  await wait(300);
  await reply(Response.json({ error: 'offline' }, { status: 500 }));
  expect(result.current).toBe('offline');
  await wait(300);
  expect(asks).toHaveLength(2);
});

it('clears the error and delivers the data when the next poll succeeds', async () => {
  const { reply } = stubServer();
  const onData = vi.fn();
  const { result } = poll('/api/sessions/s1', onData);
  await wait(300);
  await reply(Response.json({ error: 'offline' }, { status: 500 }));
  await wait(300);
  await reply(Response.json('a'));
  expect(result.current).toBeNull();
  expect(onData).toHaveBeenCalledWith('a');
});

it('sends nothing while the url is null', async () => {
  const { asks } = stubServer();
  const { result } = poll(null);
  await wait(1000);
  expect(asks).toHaveLength(0);
  expect(result.current).toBeNull();
});

it('stops polling when the url goes null', async () => {
  const { asks, reply } = stubServer();
  const onData = vi.fn();
  const { rerender } = poll('/api/sessions/s1', onData);
  await wait(300);
  await reply(Response.json('a'));
  rerender({ url: null, onData });
  await wait(1000);
  expect(asks).toHaveLength(1);
});

it('ignores a reply that arrives after the url went null', async () => {
  const { asks, reply } = stubServer();
  const onData = vi.fn();
  const { rerender } = poll('/api/sessions/s1', onData);
  await wait(300);
  expect(asks).toHaveLength(1);
  rerender({ url: null, onData });
  await reply(Response.json('a'));
  expect(onData).not.toHaveBeenCalled();
});
