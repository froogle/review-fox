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

  it('keeps the whole path when a path is the end of another', () => {
    expect(tabLabels(['index.ts', 'src/index.ts', 'lib/src/index.ts'])).toEqual(
      new Map([
        ['index.ts', 'index.ts'],
        ['src/index.ts', 'src/index.ts'],
        ['lib/src/index.ts', 'lib/src/index.ts'],
      ]),
    );
  });
});
