import { describe, expect, it } from 'vitest';

import { fontProblems } from './browserFonts';

describe('fontProblems', () => {
  it("passes when only CI's DejaVu Sans and DejaVu Sans Mono render", () => {
    expect(
      fontProblems([
        { familyName: 'DejaVu Sans' },
        { familyName: 'DejaVu Sans Mono' },
        { familyName: 'DejaVu Sans' },
      ]),
    ).toEqual([]);
  });

  it('names a font other than DejaVu, even beside DejaVu as a fallback glyph would be', () => {
    expect(fontProblems([{ familyName: 'Noto Sans' }])).toEqual([
      "renders in Noto Sans, not CI's DejaVu fonts",
    ]);
    expect(
      fontProblems([{ familyName: 'DejaVu Sans' }, { familyName: 'Noto Color Emoji' }]),
    ).toEqual(["renders in Noto Color Emoji, not CI's DejaVu fonts"]);
  });

  it('reports a problem when no text was measured, rather than passing silently', () => {
    expect(fontProblems([])).toHaveLength(1);
  });
});
