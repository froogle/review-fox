import { errorMessage } from '../../../shared/errors';
import type { AgentSpec, Usage } from '../../agents/runner';
import {
  baseMapPrompt,
  baseMapSpec,
  findBaseMap,
  type FoundBaseMap,
  NO_DRIFT,
  renderBaseMap,
  saveBaseMap,
  withBaseCheckout,
} from '../../diagram/architectureMap';
import type { BaseMapDrift } from '../../diagram/baseMapDrift';
import {
  baseSitesAtHead,
  checkCallSites,
  withBaseSites,
  withoutCallSites,
} from '../../diagram/callSites';
import type { Cartographer } from '../../diagram/cartographer';
import type { BaseMap, Diagram } from '../../diagram/diagram';
import { saveSessionDiagram } from '../../diagram/sessionDiagram';
import { bothPaths, type ChangedFile, listChangedFiles } from '../../git/diff';
import { sessionRange } from '../../sessions/session';
import { applyAgentConfig } from '../config';
import type { CartographerBrief } from '../plan';
import { NO_USAGE, type RunDriver } from './runDriver';

// A Cartographer run (spec §7): the base map, cached per repo + base SHA and built only when none
// is reusable or on Regenerate map, then the change-centric slice on top of it. `step` says which.
export async function runCartographer(
  run: RunDriver,
  agent: Cartographer,
  brief: CartographerBrief,
  regenerateBaseMap: boolean,
): Promise<void> {
  const changed = await changedFiles(run);
  if (!changed) return;
  const found = await baseMap(
    run,
    applyAgentConfig(baseMapSpec(agent), brief.config),
    regenerateBaseMap,
  );
  if (!found) return;
  run.update(`step = 'slice'`);
  const atHead = baseSitesAtHead(
    found.base,
    run.session.baseSha,
    new Set(changed.flatMap(bothPaths)),
  );
  const baseMapText = renderBaseMap(found.base, run.session, atHead, found.drift);
  const r = run.orFail(
    await run.runAgent(brief.spec, `${brief.prompt}\n\n${baseMapText}`, {
      prior: found.usage,
      diff: brief.diff,
    }),
  );
  if (!r) return;
  const { db, exec, now } = run.deps;
  const graph = await checkCallSites(
    sessionRange(exec, run.session),
    withBaseSites(r.output, atHead),
  ).catch(() => withoutCallSites(r.output));
  run.finishWith(r, () => {
    saveSessionDiagram(db, run.session.id, run.id, graph, now().toISOString());
    return null;
  });
}

async function changedFiles(run: RunDriver): Promise<ChangedFile[] | undefined> {
  try {
    return await listChangedFiles(sessionRange(run.deps.exec, run.session));
  } catch (e) {
    run.fail(`Could not list the PR's files: ${errorMessage(e)}`);
    return undefined;
  }
}

interface BaseMapToDrawOn {
  base: BaseMap;
  drift: BaseMapDrift;
  usage: Usage;
}

// The base map to draw the slice on, with what building it cost (nothing when cached).
// undefined = the run is over or the server is stopping.
async function baseMap(
  run: RunDriver,
  spec: AgentSpec<Diagram>,
  regenerate: boolean,
): Promise<BaseMapToDrawOn | undefined> {
  let found: FoundBaseMap | undefined;
  try {
    if (!regenerate) found = await findBaseMap(run.deps, run.session);
  } catch (e) {
    run.fail(`Could not read the cached base map: ${errorMessage(e)}`);
    return undefined;
  }
  if (run.isOver()) return undefined;
  return found ? { base: found.map, drift: found.drift, usage: NO_USAGE } : buildBaseMap(run, spec);
}

async function buildBaseMap(
  run: RunDriver,
  spec: AgentSpec<Diagram>,
): Promise<BaseMapToDrawOn | undefined> {
  return runBaseMapAgent(run, spec, baseMapPrompt(run.session));
}

async function runBaseMapAgent(
  run: RunDriver,
  spec: AgentSpec<Diagram>,
  prompt: string,
): Promise<BaseMapToDrawOn | undefined> {
  const { db, exec, home, now } = run.deps;
  const { session } = run;
  run.update(`step = 'base-map'`);
  let outcome;
  try {
    outcome = await withBaseCheckout(exec, home, session, String(run.id), (cwd) =>
      run.runAgent(spec, prompt, { cwd, name: 'base-map' }),
    );
  } catch (e) {
    run.fail(`Could not check out the base commit: ${errorMessage(e)}`);
    return undefined;
  }
  const r = run.orFail(outcome, 'Base architecture map failed: ');
  if (!r) return undefined;
  try {
    const base = saveBaseMap(db, session, r.output, now().toISOString());
    return { base, drift: NO_DRIFT, usage: r.usage };
  } catch (e) {
    run.fail(`Could not save the base map: ${errorMessage(e)}`);
    return undefined;
  }
}
