import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { fetchCallsByHand } from './lintChecks/fetchCallsByHand.mjs';
import { noComments } from './lintChecks/noComments.mjs';
import { silentCatches } from './lintChecks/silentCatches.mjs';
import { staleComments } from './lintChecks/staleComments.mjs';
import { typeErrors } from './lintChecks/typeErrors.mjs';

const FINDINGS = 2;
const BROKEN = 1;

const CHECKS = [noComments, staleComments, fetchCallsByHand, silentCatches, typeErrors];

const LINTABLE = /\.(ts|tsx|js|mjs|cjs)$/;

const bin = (name) => fileURLToPath(new URL(`../node_modules/.bin/${name}`, import.meta.url));

const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' });

const git = (...args) => run('git', args);

const lines = (text) => text.split('\n').filter(Boolean);

const changedLinesSince = (base, file) => {
  const changed = new Set();
  for (const hunk of git('diff', '-U0', '--no-color', base, '--', file).matchAll(
    /^@@ \S+ \+([\d,]+) @@/gm,
  )) {
    const [start, count = 1] = hunk[1].split(',').map(Number);
    for (let line = start; line < start + count; line += 1) changed.add(line);
  }
  return changed;
};

const everyLine = (file) => {
  const count = readFileSync(file, 'utf8').split('\n').length;
  return new Set(Array.from({ length: count }, (_, i) => i + 1));
};

const changesSince = (base) => {
  const tracked = lines(git('diff', '--name-only', '--diff-filter=d', base)).map((file) => ({
    file,
    lines: changedLinesSince(base, file),
  }));
  const untracked = lines(git('ls-files', '--others', '--exclude-standard'))
    .filter((file) => statSync(file).isFile())
    .map((file) => ({
      file,
      lines: everyLine(file),
    }));
  return [...tracked, ...untracked].filter(({ file }) => existsSync(file));
};

const runTool = (name, args, fix) => {
  const result = spawnSync(bin(name), args, { stdio: 'inherit' });
  if (result.status === 0) return [];
  if (result.status === 1) return [{ tool: name, fix }];
  throw new Error(`${name} failed to run (exit ${String(result.status)})`);
};

const runLinters = (files) => {
  if (files.length === 0) return [];
  const lintable = files.filter((file) => LINTABLE.test(file));
  return [
    ...runTool(
      'prettier',
      ['--check', '--ignore-unknown', ...files],
      `Run: npx prettier --write ${files.join(' ')}`,
    ),
    ...(lintable.length === 0
      ? []
      : runTool(
          'eslint',
          ['--max-warnings', '0', '--no-warn-ignored', ...lintable],
          'Fix each ESLint problem listed above at its file and line. Run `npx eslint --fix <file>` first for the ones it can fix. Do not add a suppression unless docs/engineering/ENGINEERING_STANDARDS.md "Suppressions" allows it.',
        )),
  ];
};

const report = (toolFailures, findings) => {
  for (const { tool, fix } of toolFailures) {
    console.log(`\n${tool} reported problems (see its output above).\n  Fix: ${fix}`);
  }
  for (const { file, line, problem, fix } of findings) {
    console.log(`\n${file}:${String(line)}: ${problem}\n  Fix: ${fix}`);
  }
  const total = toolFailures.length + findings.length;
  console.log(total === 0 ? '\nlint: clean' : `\nlint: ${String(total)} problem(s) found`);
  return total === 0 ? 0 : FINDINGS;
};

const main = () => {
  process.chdir(git('rev-parse', '--show-toplevel').trim());
  const base = process.argv[2] ?? git('merge-base', 'HEAD', 'main').trim();
  git('rev-parse', '--verify', '--quiet', base);
  const changes = changesSince(base);
  const toolFailures = runLinters(changes.map(({ file }) => file));
  const findings = CHECKS.flatMap((check) => check(changes));
  return report(toolFailures, findings);
};

try {
  process.exit(main());
} catch (error) {
  console.error(`lint harness broke: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(BROKEN);
}
