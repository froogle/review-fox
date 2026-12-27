import { act } from '@testing-library/react';

const MAX_TURN_PAIRS = 50;
const HISTORY_EVENTS = ['popstate', 'hashchange'] as const;

const turn = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

const waitUntilQuiet = async (eventsSoFar: () => number) => {
  for (let pair = 0; pair < MAX_TURN_PAIRS; pair += 1) {
    const before = eventsSoFar();
    await turn();
    await turn();
    if (eventsSoFar() === before) return;
  }
  throw new Error(
    `history still moving after ${MAX_TURN_PAIRS} turns: ${eventsSoFar()} events, at ${window.location.href}`,
  );
};

export const moveHistory = (move: () => void): Promise<void> =>
  act(async () => {
    let events = 0;
    const heard = () => {
      events += 1;
    };
    for (const type of HISTORY_EVENTS) window.addEventListener(type, heard);
    try {
      move();
      await waitUntilQuiet(() => events);
    } finally {
      for (const type of HISTORY_EVENTS) window.removeEventListener(type, heard);
    }
  });
