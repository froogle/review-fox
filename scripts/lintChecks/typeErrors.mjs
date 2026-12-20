import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = (name) => fileURLToPath(new URL(`../../node_modules/.bin/${name}`, import.meta.url));

const DIAGNOSTIC = /^(.+)\((\d+),\d+\): error (TS\d+: .*)$/;

const FIX = [
  "Fix the type error at this line so `npm run typecheck` passes; the message above is tsc's, with the project's tsconfig.json.",
  'Change the code to satisfy the type, or correct the type if it is wrong.',
  'Do not cast with `as`, use `any`, add `!`, or add a `@ts-` comment to silence it (docs/engineering/ENGINEERING_STANDARDS.md).',
  'For an exactOptionalPropertyTypes error (TS2375, TS2379), do not pass a possibly-undefined value to an optional property: leave the property out when the value is undefined, for example `...(value !== undefined && { key: value })`, or give it a defined value.',
].join(' ');

const NOT_CHANGED =
  ' (this line did not change: an edit elsewhere, often to a type this code uses, broke it)';

const diagnostics = (output) => {
  const found = [];
  for (const line of output.split('\n')) {
    const match = DIAGNOSTIC.exec(line);
    if (match) found.push({ file: match[1], line: Number(match[2]), message: match[3] });
    else if (line.startsWith(' ') && found.length > 0)
      found.at(-1).message += `\n    ${line.trim()}`;
  }
  return found;
};

export const typeErrors = (changes) => {
  const result = spawnSync(bin('tsc'), ['--pretty', 'false'], { encoding: 'utf8' });
  if (result.status === 0) return [];
  const found = diagnostics(result.stdout);
  if (found.length === 0) {
    throw new Error(
      `tsc failed to run (exit ${String(result.status)}): ${result.stdout}${result.stderr}`,
    );
  }
  const changedLines = new Map(changes.map(({ file, lines }) => [file, lines]));
  return found.map(({ file, line, message }) => ({
    file,
    line,
    problem: `type error ${message}${changedLines.get(file)?.has(line) ? '' : NOT_CHANGED}`,
    fix: FIX,
  }));
};
