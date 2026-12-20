import { describe, expect, it } from 'vitest';

import { shortPath } from './shortPath';

const shown = (path: string, fit: number | null, oldPath: string | null = null) => {
  const { folder, name } = shortPath(path, oldPath, fit);
  return folder + name;
};

describe('shortPath', () => {
  it('shows the whole path when it fits or the room is not known', () => {
    expect(shown('server/review/confidentiality.test.ts', 40)).toBe(
      'server/review/confidentiality.test.ts',
    );
    expect(shown('server/review/confidentiality.test.ts', null)).toBe(
      'server/review/confidentiality.test.ts',
    );
    expect(shortPath('GLOSSARY.md', null, 11)).toEqual({ folder: '', name: 'GLOSSARY.md' });
  });

  it('drops whole folders from the middle, keeping the top folder and the name', () => {
    expect(shown('server/review/confidentiality.test.ts', 34)).toBe(
      'server/…/confidentiality.test.ts',
    );
    expect(shown('docs/engineering/ARCHITECTURE.md', 25)).toBe('docs/…/ARCHITECTURE.md');
    expect(shown('web/diagram/layout/architectureMap.test.ts', 36)).toBe(
      'web/…/layout/architectureMap.test.ts',
    );
    expect(shortPath('docs/adr/0002-hc-runner.md', null, 22)).toEqual({
      folder: '…/',
      name: '0002-hc-runner.md',
    });
  });

  it('cuts a name too long for the room at its end', () => {
    expect(shown('docs/adr/0002-hc-runner.md', 10)).toBe('0002-hc-r…');
    expect(shown('docs/adr/0002-hc-runner.md', 1)).toBe('…');
  });

  it('keeps a rename to its new path when both do not fit', () => {
    expect(shown('web/b.ts', 12, 'web/a.ts')).toBe('→ web/b.ts');
    expect(shown('web/b.ts', 30, 'web/a.ts')).toBe('web/a.ts → web/b.ts');
  });

  it('never shows more than the room, nor a character the path does not have', () => {
    const paths = [
      'server/review/confidentiality.test.ts',
      'docs/adr/0002-hc-runner.md',
      'server/diagram/architectureMap.test.ts',
      'docs/engineering/ARCHITECTURE.md',
      'README.md',
    ];
    for (const path of paths)
      for (let fit = 2; fit <= 45; fit++) {
        const text = shown(path, fit);
        expect(text.length).toBeLessThanOrEqual(fit);
        const pieces = text.split('…').filter((piece) => piece !== '' && piece !== '/');
        expect(pieces.length).toBeGreaterThan(0);
        for (const piece of pieces) expect(path).toContain(piece);
      }
  });
});
