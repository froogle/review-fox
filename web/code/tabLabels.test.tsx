import { describe, expect, it } from 'vitest';

import { tabLabels } from './tabLabels';

describe('tabLabels (the text each code tab shows)', () => {
  it('shows the bare file name when the names differ', () => {
    expect(tabLabels(['src/deep/nested/routes.ts', 'src/app.ts'])).toEqual(
      new Map([
        ['src/deep/nested/routes.ts', 'routes.ts'],
        ['src/app.ts', 'app.ts'],
      ]),
    );
  });

  it('adds the parent folder when two files share a name', () => {
    expect(tabLabels(['src/a/index.ts', 'src/b/index.ts'])).toEqual(
      new Map([
        ['src/a/index.ts', 'a/index.ts'],
        ['src/b/index.ts', 'b/index.ts'],
      ]),
    );
  });

  it('adds folders until the labels differ when the clash is two levels deep', () => {
    expect(tabLabels(['x/a/index.ts', 'y/a/index.ts'])).toEqual(
      new Map([
        ['x/a/index.ts', 'x/a/index.ts'],
        ['y/a/index.ts', 'y/a/index.ts'],
      ]),
    );
  });

  it('keeps a top-level file whole when a nested file has the same name', () => {
    expect(tabLabels(['README.md', 'docs/README.md'])).toEqual(
      new Map([
        ['README.md', 'README.md'],
        ['docs/README.md', 'docs/README.md'],
      ]),
    );
  });

  it('gives different labels, each the end of its path, when each path is the end of the next', () => {
    const paths = ['index.ts', 'src/index.ts', 'lib/src/index.ts'];
    const labels = tabLabels(paths);
    const shown = paths.map((path) => labels.get(path) ?? '');
    expect(new Set(shown).size).toBe(3);
    for (const [i, path] of paths.entries()) {
      expect(shown[i]).not.toBe('');
      expect(path === shown[i] || path.endsWith(`/${shown[i]}`)).toBe(true);
    }
  });

  it('shows the file name for a single path', () => {
    expect(tabLabels(['src/very/long/nested/folder/checkout.ts'])).toEqual(
      new Map([['src/very/long/nested/folder/checkout.ts', 'checkout.ts']]),
    );
  });

  it('gives no labels for no paths', () => {
    expect(tabLabels([])).toEqual(new Map());
  });
});
