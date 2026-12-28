import { writeFile } from 'node:fs/promises';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorMessage } from '../shared/errors';
import { chooseRunner } from './agents/chooseRunner';
import { claudeCodeRunner } from './agents/claudeCodeRunner';
import { commandRunnerFromEnv } from './agents/commandRunner';
import { createHcRunner, recoverHcRuns } from './agents/hcRunner';
import { xdgTerminals } from './agents/openTerminal';
import { spawnAgent } from './agents/spawn';
import { type CliOptions, parseOptions, reachableUrls, USAGE } from './cliOptions';
import { foxBanner } from './foxBanner';
import { exec, spawnDetached } from './infra/exec';
import { startServer } from './start';
import { readVersion } from './update/version';

const env = process.env;
let options: CliOptions;
try {
  options = parseOptions(process.argv.slice(2), env);
} catch (err) {
  console.error(`${errorMessage(err)}\n\n${USAGE}`);
  process.exit(2);
}
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}
// The review-fox checkout this file runs from.
const appDir = fileURLToPath(new URL('..', import.meta.url));
if (options.version) {
  console.log(await readVersion(appDir));
  process.exit(0);
}
const home = env['REVIEW_FOX_HOME'] ?? join(homedir(), '.review-fox');
const roots = (env['REVIEW_FOX_ROOTS'] ?? join(homedir(), 'develops')).split(':').filter(Boolean);
const webDir = fileURLToPath(new URL('../web/dist', import.meta.url));

// Agents run in herdr-core terminals when hc is available (spec §6.8, ADR 0002), else `claude -p`.
// REVIEW_FOX_RUNNER=cli|hc overrides.
let commandRunner: ReturnType<typeof commandRunnerFromEnv>;
try {
  commandRunner = commandRunnerFromEnv(env, spawnAgent, process.cwd());
} catch (err) {
  console.error(errorMessage(err));
  process.exit(2);
}
const choice = commandRunner ? null : await chooseRunner(env, exec);
const fallback = choice?.fallback ?? null;
if (fallback !== null)
  console.log(`Running agents with claude -p: ${fallback} (set REVIEW_FOX_RUNNER to choose).`);
const useHc = choice?.kind === 'hc';
const hcOptions = {
  exec,
  spawn: spawnAgent,
  userHome: homedir(),
  runsDir: join(home, 'runs'),
  env,
};
// Runs left by a server that died mid-run: give back their folder trust, end their terminals.
// Always, not only with hc as the backend now: the last server may have used it (a no-op without run dirs).
await recoverHcRuns(hcOptions);
const hcRunner = useHc ? createHcRunner(hcOptions) : null;
const runner = commandRunner ?? hcRunner ?? claudeCodeRunner(env);

// Started by bin/review-fox: Update & restart writes the release tag for the launcher, stops as
// on SIGTERM and exits 75, and the launcher applies the update and starts the server again.
// `shutdown` is declared below; it is only called once the server is up.
const launcher =
  env['REVIEW_FOX_LAUNCHER'] === '1'
    ? {
        requestRestart: (tag: string) =>
          writeFile(join(home, 'update-target'), `${tag}\n`).then(
            () => shutdown(75),
            (e: unknown) => {
              console.error(`Could not request the update: ${errorMessage(e)}`);
              throw e;
            },
          ),
      }
    : undefined;

const { host } = options;
const { app, port } = await startServer({
  home,
  roots,
  host,
  port: options.port,
  webDir,
  appDir,
  runner,
  ...(useHc && { terminals: xdgTerminals(spawnDetached) }),
  runnerFallback: fallback,
  checkUpdatesOnStart: true,
  reviewOnOpen: true,
  ...(launcher && { launcher }),
});
const urls = reachableUrls(host, port, networkInterfaces());
const [url] = urls;
const urlList = urls.map((u) => `  ${u}`).join('\n');
if (process.stdout.isTTY) console.log(foxBanner().join('\n'));
const hcNote = useHc ? ' (agents in hc terminals)' : '';
const agentsIn = commandRunner ? ` (agents through ${commandRunner.provider})` : hcNote;
console.log(`review-fox running${agentsIn} at:\n${urlList}`);
if (commandRunner) {
  console.log(
    `Agents run through ${commandRunner.provider} with none of Claude Code's isolation: give it flags that keep it read-only and ignore project config (docs/adr/0011-ai-providers.md).`,
  );
}
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  console.log(
    `Reachable from the network on ${host} WITHOUT authentication. Use --host 127.0.0.1 to keep it local.`,
  );
}

if (options.open) {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  exec(opener, [url], { timeoutMs: 0 }).catch(() => console.log(`Open ${url} in your browser.`));
}

// Ctrl-C, or SIGTERM (scripts/dev.mjs, tsx watch): cancel the agents and wait for their hc
// terminals, folder trust and session logs to be cleaned up, then exit with `code` (75 asks the
// launcher to apply an update). A second signal exits at once.
const stop = async (code: number) => {
  await app.close();
  await hcRunner?.close();
  process.exit(code);
};
const exitNow = () => process.exit(1);
function shutdown(code: number) {
  process.off('SIGINT', onSignal).off('SIGTERM', onSignal);
  process.on('SIGINT', exitNow).on('SIGTERM', exitNow);
  stop(code).catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
// Not `shutdown` itself: Node passes a signal listener the signal's name.
const onSignal = () => shutdown(0);
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);
