import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { openBrowser } from '../smoke/browser.mjs';
import { demoEnv, makeDemo } from './demoData.mjs';
import { takeShots } from './screens.mjs';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const bin = (name) => join(projectRoot, 'node_modules', '.bin', name);
const FIRST_PORT = 4319;

const holdPort = (port) =>
  new Promise((resolve) => {
    const holder = createServer();
    holder.once('error', () => resolve(null));
    holder.listen(port, '127.0.0.1', () => resolve(holder));
  });

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

const demoInUse = async (demo) => {
  const pid = Number(await readFile(join(demo, 'demo.pid'), 'utf8').catch(() => ''));
  return pid > 0 && isAlive(pid);
};

const claimPort = async () => {
  for (let port = FIRST_PORT; ; port++) {
    const holder = await holdPort(port);
    if (!holder) continue;
    const demo = `/tmp/review-fox-demo-${port}`;
    if (!(await demoInUse(demo))) return { port, demo, holder };
    holder.close();
  }
};

const run = (command, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: projectRoot, env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} exited ${code}`)),
    );
  });

const api = async (base, path, body) => {
  const response = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
};

const until = async (what, check) => {
  for (const deadline = Date.now() + 60_000; Date.now() < deadline; await sleep(250)) {
    const found = await check();
    if (found) return found;
  }
  throw new Error(`timed out waiting for ${what}`);
};

const { values: options } = parseArgs({
  options: { shots: { type: 'string' }, width: { type: 'string', default: '1280' } },
});
const width = Number(options.width);
if (!Number.isSafeInteger(width) || width <= 0) {
  console.error(`demo: --width must be a positive whole number of pixels, not "${options.width}"`);
  process.exit(1);
}

const state = {};

const killServer = (signal) => {
  try {
    process.kill(-state.server.pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
};

const stop = (code) =>
  (state.stopping ??= (async () => {
    await state.browser?.close();
    if (state.server) {
      killServer('SIGTERM');
      const force = setTimeout(() => killServer('SIGKILL'), 5000);
      await state.serverExit;
      clearTimeout(force);
      killServer('SIGKILL');
    }
    if (state.demo) await rm(state.demo, { recursive: true, force: true, maxRetries: 5 });
    process.exit(code);
  })());

const startServer = (env) => {
  state.server = spawn(bin('tsx'), ['server/main.ts'], {
    cwd: projectRoot,
    env,
    stdio: 'inherit',
    detached: true,
  });
  state.serverExit = once(state.server, 'exit');
  state.server.once('exit', (code, signal) => {
    if (state.stopping) return;
    console.error(`demo: the server stopped (${signal ?? 'exit ' + code})`);
    void stop(1);
  });
};

const notListeningYet = (error) => {
  if (error.cause?.code !== 'ECONNREFUSED') throw error;
  return [];
};

const seedSession = async (base) => {
  const repo = await until('the widgets repo', async () =>
    (await api(base, '/api/repos').catch(notListeningYet)).find((r) =>
      r.path.startsWith(`${state.demo}/`),
    ),
  );
  await api(base, '/api/repos/open', { path: repo.path });
  const created = await api(base, '/api/local-sessions', { repo: repo.path, base: 'main' });
  const session = await until('the session to open', async () => {
    const current = await api(base, `/api/sessions/${created.id}`);
    if (current.status === 'failed') {
      throw new Error(`the demo session failed to open: ${current.error}`);
    }
    return current.status === 'open' && current;
  });
  return { repo, session };
};

const main = async () => {
  const claim = await claimPort();
  state.demo = claim.demo;
  const env = demoEnv(claim.demo, claim.port, process.env);
  await makeDemo(claim.demo, env);
  await writeFile(join(claim.demo, 'demo.pid'), String(process.pid));
  claim.holder.close();
  await run(bin('vite'), ['build'], process.env);
  startServer(env);
  const base = `http://127.0.0.1:${claim.port}`;
  const { repo, session } = await seedSession(base);
  if (options.shots) {
    state.browser = await openBrowser(options.shots, 'demo', state.demo);
    await takeShots(state.browser, { base, repo, session, width });
    return stop(state.browser.failed ? 1 : 0);
  }
  console.log(`\ndemo: home     ${base}/#/`);
  console.log(`demo: repo     ${base}/#/repo/${encodeURIComponent(repo.path)}`);
  console.log(`demo: session  ${base}/#/session/${session.id}`);
  console.log('demo: Ctrl-C stops it and removes the demo folder');
};

process.on('SIGINT', () => void stop(0));
process.on('SIGTERM', () => void stop(0));
main().catch((error) => {
  if (state.stopping) return;
  console.error(`demo: ${error.message}`);
  void stop(1);
});
