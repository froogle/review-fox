import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useAction } from './useAction';

it('is pending until the action is done', async () => {
  let finish!: () => void;
  const { result } = renderHook(() => useAction(() => new Promise<void>((r) => (finish = r))));
  expect(result.current).toMatchObject({ pending: false, error: null });

  act(() => void result.current.run());
  expect(result.current).toMatchObject({ pending: true, error: null });

  await act(async () => finish());
  expect(result.current).toMatchObject({ pending: false, error: null });
});

it('turns a failure into its message, and clears it as soon as it runs again', async () => {
  const fn = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('offline'));
  const { result } = renderHook(() => useAction(fn));

  await act(() => result.current.run()); // would throw here if `run` rejected
  expect(result.current).toMatchObject({ pending: false, error: 'offline' });

  fn.mockReturnValueOnce(new Promise(() => {}));
  act(() => void result.current.run());
  expect(result.current).toMatchObject({ pending: true, error: null });
});
