import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readStored, useStoredFlag, writeStored } from './stored';

const KEY = 'review-fox.test';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

// A browser set to block site data throws on every use of localStorage.
function blockStorage() {
  const blocked = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
}

describe('stored values', () => {
  it('reads back the text it wrote, and null when nothing is stored', () => {
    expect(readStored(KEY)).toBeNull();
    writeStored(KEY, '320');
    expect(localStorage.getItem(KEY)).toBe('320');
    expect(readStored(KEY)).toBe('320');
  });

  it('finds nothing and does not throw when storage is blocked', () => {
    blockStorage();
    expect(() => writeStored(KEY, '320')).not.toThrow();
    expect(readStored(KEY)).toBeNull();
  });
});

describe('useStoredFlag', () => {
  it('starts from the initial value and remembers a change as "true" or "false"', () => {
    const first = renderHook(() => useStoredFlag(KEY, true));
    expect(first.result.current[0]).toBe(true);
    act(() => first.result.current[1](false));
    expect(first.result.current[0]).toBe(false);
    expect(localStorage.getItem(KEY)).toBe('false');
    expect(renderHook(() => useStoredFlag(KEY, true)).result.current[0]).toBe(false);
  });

  it('still switches when storage is blocked', () => {
    blockStorage();
    const { result } = renderHook(() => useStoredFlag(KEY, true));
    expect(result.current[0]).toBe(true);
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
  });
});
