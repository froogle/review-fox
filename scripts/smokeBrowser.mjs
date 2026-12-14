// What the browser smoke checks (smokeMonaco.mjs, smokeLayout.mjs) share: production-builds one
// page of web/smoke/ with the app's Vite config, serves it, and drives headless Chromium over CDP.
// Screenshots go to the directory given as the script's argument, or to a new temp directory.
//   CHROME=<binary> to pick the browser
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

import { build } from 'vite';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.ttf': 'font/ttf',
};

// Builds and opens web/smoke/<name>.html.
export async function openSmokePage(name) {
  const root = resolve(import.meta.dirname, '..');
  const work = mkdtempSync(join(tmpdir(), `smoke-${name}-`));
  const shots = resolve(process.argv[2] ?? work);
  mkdirSync(shots, { recursive: true });

  const outDir = join(work, 'dist');
  await build({
    configFile: join(root, 'vite.config.ts'),
    logLevel: 'error',
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: { input: join(root, `web/smoke/${name}.html`) },
    },
  });

  const server = await serve(outDir);
  const { chrome, wsUrl } = await startChrome(join(work, 'chrome'));
  const { ws, send, errors } = await connect(wsUrl);
  await send('Runtime.enable');
  await send('Log.enable');

  // The expression's value (awaited if it is a promise); undefined if it throws.
  const evaluate = async (expression) => {
    const { result } = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    return result.value;
  };

  return {
    // Exceptions, console errors and warnings, and log errors since the last `open`.
    errors: () => errors.filter((e) => !e.includes('favicon')),
    async setWindow(width, height) {
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
    },
    async open(query) {
      errors.length = 0;
      const { port } = server.address();
      await send('Page.navigate', { url: `http://127.0.0.1:${port}/smoke/${name}.html?${query}` });
    },
    evaluate,
    // Drags the middle of the element `selector` finds sideways by `dx` px, with the mouse.
    async drag(selector, dx) {
      const { x, y } = await evaluate(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      const mouse = (type, at) =>
        send('Input.dispatchMouseEvent', {
          type,
          x: at,
          y,
          button: 'left',
          buttons: 1,
          clickCount: 1,
        });
      await mouse('mousePressed', x);
      await mouse('mouseMoved', x + dx);
      await mouse('mouseReleased', x + dx);
    },
    // Saves <file>.png and returns its path.
    async screenshot(file) {
      const shot = join(shots, `${file}.png`);
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(shot, Buffer.from(data, 'base64'));
      return shot;
    },
    close() {
      ws.close();
      chrome.kill();
      server.close();
    },
  };
}

async function serve(dir) {
  const server = createServer((req, res) => {
    const file = join(dir, decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname));
    if (!file.startsWith(dir) || !existsSync(file)) return res.writeHead(404).end();
    res
      .writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
      .end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}

async function startChrome(profile) {
  const chrome = spawn(
    process.env.CHROME ?? 'chromium',
    [
      '--headless=new',
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  let wsUrl;
  for (let i = 0; wsUrl === undefined && i < 100; i++) {
    await sleep(100);
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n', 1)[0];
      wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(
        (t) => t.type === 'page',
      )?.webSocketDebuggerUrl;
    } catch {
      // Not listening yet: try again.
    }
  }
  if (!wsUrl) throw new Error('Chromium did not start (set CHROME=<binary>)');
  return { chrome, wsUrl };
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d.result);
      pending.delete(d.id);
    }
    const error = pageError(d);
    if (error !== null) errors.push(error);
  });
  let id = 0;
  const send = (method, params = {}) =>
    new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  return { ws, send, errors };
}

// The exception, console error or warning, or log error a DevTools message reports; null if none.
function pageError(d) {
  if (d.method === 'Runtime.exceptionThrown')
    return d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text;
  if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type))
    return d.params.args.map((a) => a.value ?? a.description).join(' ');
  if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error')
    return `${d.params.entry.text} ${d.params.entry.url ?? ''}`;
  return null;
}
