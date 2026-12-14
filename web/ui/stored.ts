import { useState } from 'react';

// What this browser remembers, in localStorage. The browser may block storage, which then
// throws: reads find nothing and writes are dropped, so the screen works but forgets.

export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked
  }
}

export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage blocked or full: the value just isn't remembered
  }
}

// A remembered boolean.
export function useStoredFlag(
  key: string,
  initial: boolean,
): readonly [boolean, (next: boolean) => void] {
  const [on, setOn] = useState(() => {
    const v = readStored(key);
    return v === null ? initial : v === 'true';
  });
  const set = (next: boolean) => {
    setOn(next);
    writeStored(key, String(next));
  };
  return [on, set] as const;
}
