import { describe, expect, it } from 'vitest';

import { casesToRun } from './casesToRun';

const CASES = [
  { name: '1024-list' },
  { name: '640-list', resize: true },
  { name: '1024-draft' },
  { name: '1600-map' },
];
const names = (env: Record<string, string>) => casesToRun(CASES, env).map((c) => c.name);

describe('casesToRun', () => {
  it('runs every case when nothing is chosen', () => {
    expect(names({})).toEqual(CASES.map((c) => c.name));
  });

  it('runs each case in exactly one part, and a resize case with the page it resizes', () => {
    expect(names({ SMOKE_PART: '1/2' })).toEqual(['1024-list', '640-list', '1600-map']);
    expect(names({ SMOKE_PART: '2/2' })).toEqual(['1024-draft']);
  });

  it('opens the page a chosen resize case carries on from', () => {
    expect(names({ SMOKE_ONLY: '640' })).toEqual(['1024-list', '640-list']);
  });

  it.each([{ SMOKE_ONLY: 'no-such-case' }, { SMOKE_PART: '5/6' }])(
    'fails instead of passing with nothing checked: %o',
    (env) => {
      expect(() => names(env)).toThrow('no case to run');
    },
  );

  it.each(['3/2', '0/6', '2'])('refuses SMOKE_PART=%s', (part) => {
    expect(() => names({ SMOKE_PART: part })).toThrow('SMOKE_PART is "part/parts"');
  });
});
