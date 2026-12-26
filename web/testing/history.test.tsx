import { describe, expect, onTestFinished, test, vi } from 'vitest';

import { moveHistory } from './history';

const slowMachine = () => {
  vi.stubGlobal('setImmediate', (fn: (...args: unknown[]) => void, ...args: unknown[]) =>
    setTimeout(fn, 5, ...args),
  );
};

const push = (...hashes: string[]) => {
  for (const hash of hashes) window.history.pushState(null, '', hash);
};

const watchHelperListeners = () => {
  const added = vi.spyOn(window, 'addEventListener');
  const removed = vi.spyOn(window, 'removeEventListener');
  return () => {
    const helperListeners = added.mock.calls.filter(
      ([type]) => type === 'popstate' || type === 'hashchange',
    );
    expect(helperListeners.length).toBeGreaterThan(0);
    for (const [type, listener] of helperListeners) {
      expect(removed.mock.calls.some(([t, l]) => t === type && l === listener)).toBe(true);
    }
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

const undoFirstVisitTo = (hash: string) => {
  let undone = false;
  window.addEventListener('popstate', () => {
    if (undone || window.location.hash !== hash) return;
    undone = true;
    window.history.go(-1);
  });
};

test('a move with nowhere to go returns, the address unchanged', async () => {
  slowMachine();
  expect(window.history).toHaveLength(1);
  const address = window.location.href;

  await moveHistory(() => {
    window.history.back();
  });

  expect(window.location.href).toBe(address);
});

describe('on a busy machine', () => {
  test('a cancelled Forward undone by a listener, then Back, ends one before where it started', async () => {
    slowMachine();
    push('#/a', '#/b', '#/c');
    await moveHistory(() => {
      window.history.back();
    });
    expect(window.location.hash).toBe('#/b');
    undoFirstVisitTo('#/c');

    await moveHistory(() => {
      window.history.forward();
    });
    expect(window.location.hash).toBe('#/b');

    await moveHistory(() => {
      window.history.back();
    });
    expect(window.location.hash).toBe('#/a');
  });

  test('returns only after a chain of six answering moves has landed', async () => {
    slowMachine();
    push('#/e0', '#/e1', '#/e2', '#/e3', '#/e4', '#/e5', '#/e6', '#/e7');
    await moveHistory(() => {
      window.history.go(-7);
    });
    expect(window.location.hash).toBe('#/e0');
    let answers = 0;
    window.addEventListener('popstate', () => {
      if (answers === 6) return;
      answers += 1;
      window.history.forward();
    });

    await moveHistory(() => {
      window.history.forward();
    });

    expect(answers).toBe(6);
    expect(window.location.hash).toBe('#/e7');
  });

  test('history that never stops moving fails with the event count and the address, then stops listening', async () => {
    slowMachine();
    push('#/p0', '#/p1', '#/p2');
    let goForward = true;
    const bounce = () => {
      window.history.go(goForward ? 1 : -1);
      goForward = !goForward;
    };
    window.addEventListener('popstate', bounce);
    onTestFinished(() => {
      window.removeEventListener('popstate', bounce);
    });
    const helperListenersRemoved = watchHelperListeners();

    const started = Date.now();
    await expect(
      moveHistory(() => {
        window.history.back();
      }),
    ).rejects.toThrow(/^history still moving after 50 turns: \d+ events, at \S*#\/p[12]$/);
    expect(Date.now() - started).toBeLessThan(3000);

    window.removeEventListener('popstate', bounce);
    helperListenersRemoved();
    await settle();
  });

  test('a hash change returns after its hashchange listener has run', async () => {
    slowMachine();
    const heard: string[] = [];
    const listener = () => {
      heard.push(window.location.hash);
    };
    window.addEventListener('hashchange', listener);

    await moveHistory(() => {
      window.location.hash = '#/x';
    });

    window.removeEventListener('hashchange', listener);
    expect(heard).toEqual(['#/x']);
  });

  test('a move that throws reaches the caller and leaves no listener behind', async () => {
    slowMachine();
    const helperListenersRemoved = watchHelperListeners();

    await expect(
      moveHistory(() => {
        throw new Error('move failed');
      }),
    ).rejects.toThrow('move failed');

    helperListenersRemoved();
  });
});

test('at normal speed, a cancelled Forward undone by a listener, then Back, ends one before where it started', async () => {
  push('#/n-a', '#/n-b', '#/n-c');
  await moveHistory(() => {
    window.history.back();
  });
  expect(window.location.hash).toBe('#/n-b');
  undoFirstVisitTo('#/n-c');

  await moveHistory(() => {
    window.history.forward();
  });
  expect(window.location.hash).toBe('#/n-b');

  await moveHistory(() => {
    window.history.back();
  });
  expect(window.location.hash).toBe('#/n-a');
});
