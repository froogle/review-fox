// Shared by the browser checks (monaco.mjs, postReview.mjs, layout.mjs): production-builds a harness
// page from web/smoke/ with the app's Vite config, serves it, and drives it in headless Chromium
// over CDP. jsdom has no layout, so anything measured in pixels is checked this way.
//   CHROME=<binary> picks the browser; the first argument is the screenshot directory.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';

import { build } from 'vite';

import { fontProblems } from './browserFonts.ts';

const TEXT_NODE = 3;

const UBUNTU_DEJAVU_CORE = [
  'DejaVuSans.ttf',
  'DejaVuSans-Bold.ttf',
  'DejaVuSansMono.ttf',
  'DejaVuSansMono-Bold.ttf',
  'DejaVuSerif.ttf',
  'DejaVuSerif-Bold.ttf',
];

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.ttf': 'font/ttf',
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openSmokePage(name, api) {
  const root = resolve(import.meta.dirname, '../..');
  const work = mkdtempSync(join(tmpdir(), `smoke-${name}-`));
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
  const server = await serve(outDir, api);
  const browser = await openBrowser(
    resolve(process.argv[2] ?? join(work, 'screenshots')),
    name.replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
  );
  return {
    send: browser.send,
    evaluate: browser.evaluate,
    takeErrors: browser.takeErrors,
    open: (query) =>
      browser.open(`http://127.0.0.1:${server.address().port}/smoke/${name}.html?${query}`),
    resize: browser.resize,
    waitFor: browser.waitFor,
    report: browser.report,
    async finish() {
      await browser.close();
      server.closeAllConnections();
      server.close();
      rmSync(outDir, { recursive: true });
      process.exit(browser.failed ? 1 : 0);
    },
  };
}

export async function openBrowser(shotsDir, prefix, parent = tmpdir()) {
  mkdirSync(shotsDir, { recursive: true });
  const work = mkdtempSync(join(parent, 'browser-'));
  const profile = join(work, 'chrome');
  const log = join(work, 'chrome.log');
  const fontsConf = writeCiOnlyFontsConf(work);
  const chrome = spawn(
    process.env.CHROME ?? 'chromium',
    [
      '--headless=new',
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    {
      stdio: ['ignore', 'ignore', openSync(log, 'w')],
      env: { ...process.env, FONTCONFIG_FILE: fontsConf },
    },
  );
  process.on('exit', () => chrome.kill());
  const { ws, send, takeErrors, nextEvent } = await connect(
    await debuggerUrl(chrome, profile, log),
  );
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  let failed = false;
  return {
    send,
    evaluate,
    takeErrors,
    get failed() {
      return failed;
    },
    async open(url) {
      const loaded = nextEvent('Page.loadEventFired');
      let timer;
      const timedOut = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const problems = [`the page did not load in 15 s: ${url}`, ...takeErrors()];
          reject(new Error(problems.join('\n      ')));
        }, 15_000);
      });
      try {
        await Promise.race([send('Page.navigate', { url }).then(() => loaded), timedOut]);
      } finally {
        clearTimeout(timer);
      }
    },
    resize: (width, height) =>
      send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      }),
    // Polls `expression` until it is truthy, or 15 s pass; returns its last value.
    async waitFor(expression) {
      let value;
      for (let i = 0; !value && i < 150; i++) {
        await sleep(100);
        value = await evaluate(expression);
      }
      return value;
    },
    // Takes a screenshot and prints how case `name` went; `detail` goes on the same line.
    async report(name, caseProblems, detail) {
      const problems = [...caseProblems, ...fontProblems(await renderedFonts(send))];
      const shot = join(shotsDir, `${prefix}-${name}.png`);
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(shot, Buffer.from(data, 'base64'));
      const result = problems.length > 0 ? 'FAIL' : 'ok';
      console.log([result, name, ...(detail ? [detail] : []), shot].join('  '));
      for (const p of problems) console.log(`      ${p}`);
      failed ||= problems.length > 0;
    },
    async close() {
      ws.close();
      if (chrome.exitCode === null && chrome.signalCode === null) {
        const exited = once(chrome, 'exit');
        chrome.kill();
        await exited;
      }
      rmSync(work, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

function writeCiOnlyFontsConf(work) {
  const packageFonts = join(
    dirname(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/package.json')),
    'ttf',
  );
  const fonts = join(work, 'fonts');
  mkdirSync(fonts);
  for (const font of UBUNTU_DEJAVU_CORE) symlinkSync(join(packageFonts, font), join(fonts, font));
  const file = join(work, 'fonts.conf');
  writeFileSync(
    file,
    `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>${fonts}</dir>
  <cachedir>${join(work, 'fontconfig-cache')}</cachedir>
  <alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>
  <alias><family>monospace</family><prefer><family>DejaVu Sans Mono</family></prefer></alias>
  <alias><family>serif</family><prefer><family>DejaVu Serif</family></prefer></alias>
  <match target="font">
    <edit name="antialias" mode="assign"><bool>true</bool></edit>
    <edit name="hinting" mode="assign"><bool>true</bool></edit>
    <edit name="hintstyle" mode="assign"><const>hintslight</const></edit>
  </match>
</fontconfig>
`,
  );
  return file;
}

async function renderedFonts(send) {
  await send('DOM.enable');
  await send('CSS.enable');
  const { root } = await send('DOM.getDocument', { depth: -1 });
  const fonts = [];
  for (const nodeId of elementsHoldingText(root)) {
    const answerOrNodeGone = await send('CSS.getPlatformFontsForNode', { nodeId });
    fonts.push(...(answerOrNodeGone?.fonts ?? []));
  }
  return fonts;
}

function elementsHoldingText(node) {
  const children = node.children ?? [];
  const holds = children.some((c) => c.nodeType === TEXT_NODE && c.nodeValue.trim() !== '');
  const inside = children.flatMap((c) =>
    ['SCRIPT', 'STYLE'].includes(c.nodeName) ? [] : elementsHoldingText(c),
  );
  return holds ? [node.nodeId, ...inside] : inside;
}

async function serve(outDir, api) {
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    if (api && path.startsWith('/api/')) {
      const { status = 200, json } = await api(req, path);
      return res
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify(json));
    }
    const file = join(outDir, path);
    if (!file.startsWith(outDir) || !existsSync(file)) return res.writeHead(404).end();
    res
      .writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
      .end(readFileSync(file));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

// Waits up to a minute: a first start on a CI machine is slow.
async function debuggerUrl(chrome, profile, log) {
  for (let i = 0; i < 600 && chrome.exitCode === null; i++) {
    await sleep(100);
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n', 1)[0];
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const url = pages.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
      if (url) return url;
    } catch {
      // Not listening yet: try again.
    }
  }
  throw new Error(`Chromium did not start (set CHROME=<binary>):\n${readFileSync(log, 'utf8')}`);
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener('open', r));
  const pending = new Map();
  let errors = [];
  const waiting = new Map();
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    waiting.get(d.method)?.();
    waiting.delete(d.method);
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d.result);
      pending.delete(d.id);
    }
    if (d.method === 'Page.javascriptDialogOpening' && d.params.type === 'beforeunload') {
      send('Page.handleJavaScriptDialog', { accept: true });
      return;
    }
    const error = pageError(d);
    if (error !== null && !error.includes('favicon')) errors.push(error);
  });
  let id = 0;
  const send = (method, params = {}) =>
    new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  const nextEvent = (method) => new Promise((r) => waiting.set(method, r));
  const takeErrors = () => {
    const taken = errors;
    errors = [];
    return taken;
  };
  return { ws, send, takeErrors, nextEvent };
}

// The exception, console error or warning, or log error a DevTools message reports; null if none.
function pageError(d) {
  if (d.method === 'Runtime.exceptionThrown')
    return d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text;
  if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type))
    return d.params.args.map((a) => a.value ?? a.description).join(' ');
  if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error')
    return `${d.params.entry.text} ${d.params.entry.url ?? ''}`;
  if (d.method === 'Page.javascriptDialogOpening') {
    const { type, message } = d.params;
    return [`a ${type} dialog opened`, message].filter(Boolean).join(': ');
  }
  return null;
}
