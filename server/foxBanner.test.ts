import { stripVTControlCharacters } from 'node:util';

import { describe, expect, it } from 'vitest';

import { foxBanner } from './foxBanner';

describe('foxBanner', () => {
  it('prints the fox face two pixel rows to a line, in 24-bit colour', () => {
    const lines = foxBanner();
    expect(lines.map((l) => stripVTControlCharacters(l))).toEqual([
      '  ▀▄        ▄▀',
      '  ▀▀▀▄    ▄▀▀▀',
      ' ▄▀▀▀▀▀▀▀▀▀▀▀▀▄',
      '▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
      '▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
      ' ▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
      '   ▀▀▀▀▀▀▀▀▀▀',
      '      ▀▀▀▀',
    ]);
    expect(lines[0]).toContain('\u{1B}[38;2;43;27;23;48;2;43;27;23m▀\u{1B}[0m');
    expect(lines[0]).toContain('\u{1B}[38;2;180;83;28m▄\u{1B}[0m');
  });
});
