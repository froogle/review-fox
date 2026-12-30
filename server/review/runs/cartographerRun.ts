import { errorMessage } from '../../../shared/errors';
import type { AgentSpec, Usage } from '../../agents/runner';
import {
  baseMapPrompt,
  baseMapSpec,
  findBaseMap,
  type FoundBaseMap,
  needsUpdate,
  NO_DRIFT,
  renderBaseMap,
  saveBaseMap,
  withBaseCheckout,
} from '../../diagram/architectureMap';
import type { BaseMapDrift } from '../../diagram/baseMapDrift';
import {
  baseMapUpdatePrompt,
  baseMapUpdateSpec,
  hasHadAllItsUpdates,
} from '../../diagram/baseMapUpdate';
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
import { applyAgentConfig, type ReviewerConfig } from '../config';
import type { CartographerBrief } from '../plan';
import { NO_USAGE, type Outcome, type RunDriver } from './runDriver';

export async function runCartographer(
  run: RunDriver,
  agent: Cartographer,
  brief: CartographerBrief,
  regenerateBaseMap: boolean,
): Promise<void> {
  const changed = await changedFiles(run);
  if (!changed) return;
  const found = await baseMap(run, agent, brief.config, regenerateBaseMap);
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
  const saveDiagram = () => {
    saveSessionDiagram(db, run.session.id, run.id, graph, now().toISOString());
    return null;
  };
  run.finishWith(r, saveDiagram, found.note);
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
  note?: string;
}

// undefined = the run is over or the server is stopping.
async function baseMap(
  run: RunDriver,
  agent: Cartographer,
  config: ReviewerConfig | undefined,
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
  if (!found) return buildInFull(run, agent, config, NO_USAGE);
  if (!needsUpdate(found)) return { base: found.map, drift: found.drift, usage: NO_USAGE };
  if (hasHadAllItsUpdates(found.map.graph)) return buildInFull(run, agent, config, NO_USAGE);
  return updateOrBuildInFull(run, agent, config, found);
}

async function updateOrBuildInFull(
  run: RunDriver,
  agent: Cartographer,
  config: ReviewerConfig | undefined,
  found: FoundBaseMap,
): Promise<BaseMapToDrawOn | undefined> {
  const spec = applyAgentConfig(baseMapUpdateSpec(agent, found), config);
  const prompt = baseMapUpdatePrompt(run.session, found);
  const update = await runBaseMapAgent(run, spec, prompt, NO_USAGE);
  if (!update || run.isOver()) return undefined;
  if (!('error' in update)) return saveDrawnMap(run, update.output, update.usage);

  const built = await buildInFull(run, agent, config, update.usage);
  const note = `Updating the architecture map failed, so it was built in full: ${update.error}`;
  return built && { ...built, note };
}

async function buildInFull(
  run: RunDriver,
  agent: Cartographer,
  config: ReviewerConfig | undefined,
  prior: Usage,
): Promise<BaseMapToDrawOn | undefined> {
  const spec = applyAgentConfig(baseMapSpec(agent), config);
  const outcome = await runBaseMapAgent(run, spec, baseMapPrompt(run.session), prior);
  const build = run.orFail(outcome, 'Base architecture map failed: ');
  return build && saveDrawnMap(run, build.output, build.usage);
}

async function runBaseMapAgent(
  run: RunDriver,
  spec: AgentSpec<Diagram>,
  prompt: string,
  prior: Usage,
): Promise<Outcome<Diagram> | undefined> {
  const { exec, home } = run.deps;
  run.update(`step = 'base-map'`);
  try {
    return await withBaseCheckout(exec, home, run.session, String(run.id), (cwd) =>
      run.runAgent(spec, prompt, { prior, cwd, name: 'base-map' }),
    );
  } catch (e) {
    run.fail(`Could not check out the base commit: ${errorMessage(e)}`);
    return undefined;
  }
}

function saveDrawnMap(run: RunDriver, graph: Diagram, usage: Usage): BaseMapToDrawOn | undefined {
  const { db, now } = run.deps;
  try {
    const base = saveBaseMap(db, run.session, graph, now().toISOString());
    return { base, drift: NO_DRIFT, usage };
  } catch (e) {
    run.fail(`Could not save the base map: ${errorMessage(e)}`);
    return undefined;
  }
}
