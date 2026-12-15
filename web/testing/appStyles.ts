import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// The app's stylesheet as the browser gets it: web/styles/index.css with its @imports in place.
export const appStyles = (): string => {
  const index = resolve('web/styles/index.css');
  return readFileSync(index, 'utf8').replaceAll(/@import "([^"]+)";/g, (_, path: string) =>
    readFileSync(resolve(dirname(index), path), 'utf8'),
  );
};
