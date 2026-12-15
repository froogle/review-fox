// The last part of a path, whether or not it ends in a slash.
export const baseName = (path: string): string =>
  path.split('/').findLast((part) => part !== '') ?? path;
