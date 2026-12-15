import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useJson } from './useJson';

it('ignores an answer that comes after the URL changed', async () => {
  const answers = new Map<string, (r: Response) => void>();
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => new Promise<Response>((resolve) => answers.set(url, resolve))),
  );
  const { result, rerender } = renderHook(({ url }) => useJson<string>(url), {
    initialProps: { url: '/api/a' },
  });
  rerender({ url: '/api/b' });
  await act(async () => answers.get('/api/b')?.(Response.json('b')));
  await waitFor(() => expect(result.current.data).toBe('b'));
  await act(async () => answers.get('/api/a')?.(Response.json('a')));
  expect(result.current.data).toBe('b');
});

it('clears the error on a reload, then shows the new answer', async () => {
  const fetchMock = vi.fn(async () => Response.json({ error: 'offline' }, { status: 500 }));
  vi.stubGlobal('fetch', fetchMock);
  const { result } = renderHook(() => useJson<string>('/api/a'));
  await waitFor(() => expect(result.current.error).toBe('offline'));
  fetchMock.mockResolvedValue(Response.json('a'));
  act(() => result.current.reload());
  expect(result.current).toMatchObject({ data: null, error: null });
  await waitFor(() => expect(result.current.data).toBe('a'));
});
