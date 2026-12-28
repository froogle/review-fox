const tail = (path: string, count: number): string => path.split('/').slice(-count).join('/');

const labelFor = (path: string, others: string[]): string => {
  const depth = path.split('/').length;
  let count = 1;
  while (count < depth && others.some((other) => tail(other, count) === tail(path, count))) {
    count += 1;
  }
  return tail(path, count);
};

export const tabLabels = (paths: string[]): Map<string, string> =>
  new Map(
    paths.map((path) => [
      path,
      labelFor(
        path,
        paths.filter((other) => other !== path),
      ),
    ]),
  );
