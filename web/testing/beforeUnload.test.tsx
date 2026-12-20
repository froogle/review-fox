import { expect, test } from 'vitest';

import { unloadBlocked } from './beforeUnload';

test('unloadBlocked sees a listener that blocks the unload, and no block without one', () => {
  const block = (event: Event) => {
    event.preventDefault();
  };
  window.addEventListener('beforeunload', block);
  expect(unloadBlocked()).toBe(true);
  window.removeEventListener('beforeunload', block);
  expect(unloadBlocked()).toBe(false);
});
