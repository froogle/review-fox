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
import {
  baseMapUpdatePrompt,
  baseMapUpdateSpec,
  hasHadAllItsUpdates,
} from '../../diagram/baseMapUpdate';
import { checkCallSites, dropCallSitesIn, withoutCallSites } from '../../diagram/callSites';
import type { Cartographer } from '../../diagram/cartographer';
import type { Diagram } from '../../diagram/diagram';
import {
  countOffTheMap,
  type FilesToRead,
  filesToRead,
  pathsToPlace,
  renderShortDiff,
  withAdditions,
  withBoxesAddedMeanwhile,
} from '../../diagram/prAdditions';
import { cutPrMap } from '../../diagram/prMap';
import { getSessionDiagram, hasMapOfHead, saveSessionDiagram } from '../../diagram/sessionDiagram';
import { bothPaths, type ChangedFile, listChangedFiles } from '../../git/diff';
import { sessionRange } from '../../sessions/session';
import { applyAgentConfig, type ReviewerConfig } from '../config';
import type { CartographerBrief } from '../plan';
import { NO_USAGE, type Outcome, type RunDriver } from './runDriver';

interface CartographerOptions {
  gatherBrief: (onFailure?: (error: string) => void) => Promise<CartographerBrief | undefined>;
  extraInstructions: string | null;
  regenerateBaseMap: boolean;
}

export async function runCartographer(
  run: RunDriver,
  agent: Cartographer,
  options: CartographerOptions,
): Promise<void> {
  const changed = await changedFiles(run);
  if (!changed) return;
  const found = options.regenerateBaseMap ? null : await storedBaseMap(run);
  if (found === undefined || run.isOver()) return;

  if (found && !needsUpdate(found)) {
    const first = await saveFirstMap(run, { ...found, usage: NO_USAGE }, changed);
    if (!first) return;
    const brief = await options.gatherBrief((error) =>
      finishWithStoredMap(run, first, { problem: error }),
    );
    if (brief) await addWhatIsNew(run, first, brief, options);
    return;
  }

  const brief = await options.gatherBrief();
  if (!brief) return;
  const drawn = await drawBaseMap(run, agent, brief.config, found);
  if (!drawn) return;
  const first = await saveFirstMap(run, drawn, changed);
  if (first) await addWhatIsNew(run, first, brief, options);
}

interface FirstMap {
  mapOfMain: BaseMapToDrawOn;
  wholeMap: Diagram;
  graph: Diagram;
  changed: ChangedFile[];
  mapBefore: Diagram | undefined;
}

async function saveFirstMap(
  run: RunDriver,
  mapOfMain: BaseMapToDrawOn,
  changed: ChangedFile[],
): Promise<FirstMap | undefined> {
  const { db } = run.deps;
  const wholeMap = dropCallSitesIn(mapOfMain.map.graph, changedPathsOf(changed));
  const graph = await cutForPr(run, wholeMap, changed);
  if (run.isOver()) return undefined;
  let mapBefore: Diagram | undefined;
  try {
    if (hasMapOfHead(db, run.session.id, run.session.headSha))
      mapBefore = getSessionDiagram(db, run.session.id)?.graph;
    else saveMap(run, graph);
  } catch (e) {
    run.failSave(e);
    return undefined;
  }
  run.update(`step = 'slice'`);
  return { mapOfMain, wholeMap, graph, changed, mapBefore };
}

async function cutForPr(
  run: RunDriver,
  wholeMap: Diagram,
  changed: ChangedFile[],
): Promise<Diagram> {
  const cut = cutPrMap(wholeMap, changed);
  const range = sessionRange(run.deps.exec, run.session);
  return checkCallSites(range, cut).catch(() => withoutCallSites(cut));
}

const changedPathsOf = (changed: ChangedFile[]) => new Set(changed.flatMap(bothPaths));

function saveMap(run: RunDriver, graph: Diagram) {
  const { db, now } = run.deps;
  saveSessionDiagram(db, run.session.id, run.id, graph, now().toISOString());
}

function finishWithStoredMap(
  run: RunDriver,
  { mapOfMain, graph }: FirstMap,
  { problem, usage = mapOfMain.usage }: { problem: string; usage?: Usage },
) {
  const storedMap = getSessionDiagram(run.deps.db, run.session.id)?.graph ?? graph;
  const problemNote = `The map may miss what this change adds to the code: ${problem}`;
  const note = joinNotes(mapOfMain.note, problemNote);
  run.finishWith({ output: storedMap, model: null, usage }, () => null, note);
}

function joinNotes(...notes: (string | undefined)[]): string | null {
  return notes.filter((note) => note !== undefined).join(' ') || null;
}

async function addWhatIsNew(
  run: RunDriver,
  first: FirstMap,
  brief: CartographerBrief,
  { extraInstructions }: Pick<CartographerOptions, 'extraInstructions'>,
): Promise<void> {
  const { mapOfMain, wholeMap } = first;
  const files = filesToRead(wholeMap, first.graph, brief.files);
  const nothingToRead = files.unlisted.length + files.listed.length === 0;
  if (nothingToRead && extraInstructions === null) {
    const needsNoAgent = { output: first.graph, model: null, usage: mapOfMain.usage };
    finishWithNewMap(run, first, needsNoAgent, mapOfMain.note ?? null);
    return;
  }

  const toPlace = pathsToPlace(files);
  const outcome = await askForAdditions(run, brief, mapOfMain, files, toPlace);
  if (!outcome || run.isOver()) return;
  if ('error' in outcome) {
    finishWithStoredMap(run, first, { problem: outcome.error, usage: outcome.usage });
    return;
  }
  const added = withAdditions(wholeMap, outcome.output, toPlace);
  if ('problem' in added) {
    finishWithStoredMap(run, first, { problem: added.problem, usage: outcome.usage });
    return;
  }

  const finished = await cutForPr(run, added.output, first.changed);
  const offTheMap = countOffTheMap(added.output, files);
  const offTheMapNote =
    offTheMap > 0 ? `Changed files on no box of the map: ${offTheMap}.` : undefined;
  finishWithNewMap(
    run,
    first,
    { ...outcome, output: finished },
    joinNotes(mapOfMain.note, offTheMapNote),
  );
}

async function askForAdditions(
  run: RunDriver,
  brief: CartographerBrief,
  mapOfMain: BaseMapToDrawOn,
  files: FilesToRead,
  toPlace: string[],
): Promise<Outcome<Diagram> | undefined> {
  const { usage } = mapOfMain;
  let diff: string;
  try {
    diff = await renderShortDiff(sessionRange(run.deps.exec, run.session), files);
  } catch (e) {
    return { error: `Could not read the diff: ${errorMessage(e)}`, usage };
  }
  const baseMapText = renderBaseMap(mapOfMain, run.session, toPlace);
  const prompt = `${brief.prompt}\n\n${baseMapText}\n\n${diff}`;
  return run.runAgent(brief.spec, prompt, { prior: usage });
}

function finishWithNewMap(
  run: RunDriver,
  { changed, mapBefore }: FirstMap,
  result: { output: Diagram; model: string | null; usage: Usage },
  note: string | null,
) {
  const save = () => {
    const stored = getSessionDiagram(run.deps.db, run.session.id)?.graph;
    const kept = { before: mapBefore, changedPaths: changedPathsOf(changed) };
    saveMap(run, stored ? withBoxesAddedMeanwhile(result.output, stored, kept) : result.output);
    return null;
  };
  run.finishWith(result, save, note);
}

async function changedFiles(run: RunDriver): Promise<ChangedFile[] | undefined> {
  try {
    return await listChangedFiles(sessionRange(run.deps.exec, run.session));
  } catch (e) {
    run.fail(`Could not list the PR's files: ${errorMessage(e)}`);
    return undefined;
  }
}

interface BaseMapToDrawOn extends FoundBaseMap {
  usage: Usage;
  note?: string;
}

async function storedBaseMap(run: RunDriver): Promise<FoundBaseMap | null | undefined> {
  try {
    return (await findBaseMap(run.deps, run.session)) ?? null;
  } catch (e) {
    run.fail(`Could not read the cached base map: ${errorMessage(e)}`);
    return undefined;
  }
}

async function drawBaseMap(
  run: RunDriver,
  agent: Cartographer,
  config: ReviewerConfig | undefined,
  found: FoundBaseMap | null,
): Promise<BaseMapToDrawOn | undefined> {
  if (!found || hasHadAllItsUpdates(found.map.graph))
    return buildInFull(run, agent, config, NO_USAGE);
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
    const map = saveBaseMap(db, run.session, graph, now().toISOString());
    return { map, drift: NO_DRIFT, usage };
  } catch (e) {
    run.fail(`Could not save the base map: ${errorMessage(e)}`);
    return undefined;
  }
}
