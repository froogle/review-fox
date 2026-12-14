import { describe, expect, it } from 'vitest';

import { isNewer } from './version';

describe('isNewer', () => {
  it('compares MAJOR.MINOR.PATCH by each part in turn', () => {
    expect(isNewer('1.2.4', '1.2.3')).toBe(true);
    expect(isNewer('1.3.0', '1.2.9')).toBe(true);
    expect(isNewer('2.0.0', '1.9.9')).toBe(true);
    expect(isNewer('1.2.3', '1.2.4')).toBe(false);
    expect(isNewer('0.9.9', '1.0.0')).toBe(false);
  });

  it('is false for the same version', () => {
    expect(isNewer('1.2.3', '1.2.3')).toBe(false);
  });

  it('compares numbers, not text', () => {
    expect(isNewer('0.10.0', '0.9.0')).toBe(true);
    expect(isNewer('0.9.0', '0.10.0')).toBe(false);
    expect(isNewer('1.0.10', '1.0.2')).toBe(true);
  });

  it.each(['v1.2.3', '1.2', '1.2.3-rc.1', '1.2.3.4', 'x.y.z', ''])(
    'is false when a side (%j) is not a bare MAJOR.MINOR.PATCH',
    (bad) => {
      expect(isNewer(bad, '0.0.1')).toBe(false);
      expect(isNewer('9.9.9', bad)).toBe(false);
    },
  );
});
