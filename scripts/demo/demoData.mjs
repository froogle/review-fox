import { execFile } from 'node:child_process';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const AUTHOR_NAME = 'Sam Example';
const AUTHOR_EMAIL = 'sam@example.com';

const FIRST_COMMIT = {
  'package.json': `{
  "name": "widgets",
  "version": "0.1.0",
  "type": "module",
  "scripts": { "test": "vitest run" }
}
`,
  'README.md': '# widgets\n\nA small library for pricing and listing widgets.\n',
  'src/price.ts': `export interface Widget {
  name: string;
  unitPrice: number;
}

export function totalPrice(widget: Widget, quantity: number): number {
  return widget.unitPrice * quantity;
}
`,
  'src/list.ts': `import type { Widget } from './price';

export function names(widgets: Widget[]): string[] {
  return widgets.map((w) => w.name);
}
`,
};

const UNCOMMITTED = {
  'src/price.ts': `export interface Widget {
  name: string;
  unitPrice: number;
}

export function totalPrice(widget: Widget, quantity: number, discount = 0): number {
  if (quantity < 0) throw new RangeError('quantity must not be negative');
  return widget.unitPrice * quantity * (1 - discount);
}
`,
  'src/list.ts': `import type { Widget } from './price';

export function names(widgets: Widget[]): string[] {
  return widgets.map((w) => w.name).toSorted((a, b) => a.localeCompare(b));
}
`,
  'src/stock.ts': `import type { Widget } from './price';

export function inStock(widget: Widget, counts: Map<string, number>): boolean {
  return (counts.get(widget.name) ?? 0) > 0;
}
`,
};

const STUBS = {
  gh: `#!/bin/sh
case "$*" in
  "repo view --json owner,name") echo '{"owner":{"login":"example"},"name":"widgets"}' ;;
  "api graphql --input "*) echo '{"data":{"search":{"issueCount":0,"nodes":[]}}}' ;;
  "api user") echo '{"login":"sam-example"}' ;;
  *releases/latest) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
  *) echo "gh (demo): not available offline: $*" >&2; exit 1 ;;
esac
`,
  claude: `#!/bin/sh
exec sleep 2147483647
`,
};

export function demoEnv(root, port, parentEnv) {
  const kept = Object.fromEntries(
    Object.entries(parentEnv).filter(
      ([key]) => ['LANG', 'TERM', 'TMPDIR', 'NODE_OPTIONS'].includes(key) || key.startsWith('LC_'),
    ),
  );
  const home = join(root, 'home');
  return {
    ...kept,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    GIT_CONFIG_NOSYSTEM: '1',
    REVIEW_FOX_HOME: join(root, 'data'),
    REVIEW_FOX_ROOTS: join(root, 'repos'),
    PATH: [join(root, 'bin'), parentEnv.PATH].filter(Boolean).join(delimiter),
    REVIEW_FOX_RUNNER: 'cli',
    REVIEW_FOX_NO_OPEN: '1',
    HOST: '127.0.0.1',
    PORT: String(port),
  };
}

const writeFiles = async (dir, files) => {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
};

export async function makeDemo(root, env) {
  await rm(root, { recursive: true, force: true }).catch((error) => {
    throw new Error(`cannot remove ${root}: ${error.message}`);
  });
  await mkdir(root, { mode: 0o700 });
  const repo = join(root, 'repos', 'widgets');
  await mkdir(env.XDG_CONFIG_HOME, { recursive: true });
  await mkdir(repo, { recursive: true });
  await writeFiles(join(root, 'bin'), STUBS);
  for (const name of Object.keys(STUBS)) await chmod(join(root, 'bin', name), 0o755);

  const git = (...args) =>
    execFileAsync(
      'git',
      [
        '-c',
        `user.name=${AUTHOR_NAME}`,
        '-c',
        `user.email=${AUTHOR_EMAIL}`,
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: repo, env },
    );
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', AUTHOR_NAME);
  await git('config', 'user.email', AUTHOR_EMAIL);
  await git('remote', 'add', 'origin', 'https://github.com/example/widgets.git');
  await writeFiles(repo, FIRST_COMMIT);
  await git('add', '.');
  await git('commit', '-q', '-m', 'Start the widgets library');
  await writeFiles(repo, UNCOMMITTED);
}
