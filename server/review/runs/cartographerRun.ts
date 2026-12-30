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
import type { BaseMap, Diagram } from '../../diagram/diagram';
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

  if (found) await drawOnStoredMap(run, agent, found, changed, options);
  else await drawOnNewMap(run, agent, changed, options);
}

async function drawOnStoredMap(
  run: RunDriver,
  agent: Cartographer,
  found: FoundBaseMap,
  changed: ChangedFile[],
  options: CartographerOptions,
): Promise<void> {
  const first = await saveFirstMap(run, { ...found, usage: NO_USAGE }, changed);
  if (!first) return;
  const brief = await options.gatherBrief((error) =>
    finish(run, storedMap(run, first, { problem: error, usage: NO_USAGE })),
  );
  if (!brief) return;
  const prMap = await addWhatIsNew(run, first, brief, options);
  if (!prMap) return;
  if (!needsUpdate(found)) {
    finish(run, prMap);
    return;
  }

  const updated = await updateMapOfMain(run, agent, brief.config, found, prMap.usage);
  if (updated) finish(run, prMap, OLDER_MAP_NOTE, updated.note);
}

async function drawOnNewMap(
  run: RunDriver,
  agent: Cartographer,
  changed: ChangedFile[],
  options: CartographerOptions,
): Promise<void> {
  const brief = await options.gatherBrief();
  if (!brief) return;
  const base = { agent, config: brief.config, step: 'base-map' } as const;
  const built = await buildInFull(run, base, NO_USAGE);
  if (!built || run.isOver()) return;
  if ('error' in built) {
    run.fail(built.error);
    return;
  }
  const first = await saveFirstMap(run, { ...built, drift: NO_DRIFT }, changed);
  const prMap = first && (await addWhatIsNew(run, first, brief, options));
  if (prMap) finish(run, prMap);
}

const OLDER_MAP_NOTE =
  'This map was drawn on an older map of main, so some links may be out of date.';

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
  askedFor: string[] = [],
): Promise<Diagram> {
  const cut = cutPrMap(wholeMap, changed, askedFor);
  const range = sessionRange(run.deps.exec, run.session);
  return checkCallSites(range, cut).catch(() => withoutCallSites(cut));
}

const changedPathsOf = (changed: ChangedFile[]) => new Set(changed.flatMap(bothPaths));

function saveMap(run: RunDriver, graph: Diagram) {
  const { db, now } = run.deps;
  saveSessionDiagram(db, run.session.id, run.id, graph, now().toISOString());
}

interface PrMap {
  output: Diagram;
  model: string | null;
  usage: Usage;
  note?: string | undefined;
}

function finish(run: RunDriver, prMap: PrMap, ...moreNotes: string[]) {
  const notes = [prMap.note, ...moreNotes].filter((note) => note !== undefined);
  run.finishWith(prMap, () => null, notes.join(' ') || null);
}

function storedMap(
  run: RunDriver,
  { graph }: FirstMap,
  { problem, usage }: { problem: string; usage: Usage },
): PrMap {
  const output = getSessionDiagram(run.deps.db, run.session.id)?.graph ?? graph;
  const note = `The map may miss what this change adds to the code: ${problem}`;
  return { output, model: null, usage, note };
}

async function addWhatIsNew(
  run: RunDriver,
  first: FirstMap,
  brief: CartographerBrief,
  { extraInstructions }: Pick<CartographerOptions, 'extraInstructions'>,
): Promise<PrMap | undefined> {
  const { mapOfMain, wholeMap } = first;
  const files = filesToRead(wholeMap, first.graph, brief.files);
  const nothingToRead = files.unlisted.length + files.listed.length === 0;
  if (nothingToRead && extraInstructions === null)
    return saveNewMap(run, first, { output: first.graph, model: null, usage: mapOfMain.usage });

  const toPlace = pathsToPlace(files);
  const outcome = await askForAdditions(run, brief, mapOfMain, files, toPlace);
  if (!outcome || run.isOver()) return undefined;
  const { usage } = outcome;
  if ('error' in outcome) return storedMap(run, first, { problem: outcome.error, usage });
  const added = withAdditions(wholeMap, outcome.output, {
    toPlace,
    changedPaths: changedPathsOf(first.changed),
  });
  if ('problem' in added) return storedMap(run, first, { problem: added.problem, usage });

  const askedFor = extraInstructions === null ? [] : outcome.output.nodes.map((node) => node.id);
  const output = await cutForPr(run, added.output, first.changed, askedFor);
  const offTheMap = countOffTheMap(added.output, files);
  const note = offTheMap > 0 ? `Changed files on no box of the map: ${offTheMap}.` : undefined;
  return saveNewMap(run, first, { output, model: outcome.model, usage, note });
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

function saveNewMap(
  run: RunDriver,
  { changed, mapBefore }: FirstMap,
  prMap: PrMap,
): PrMap | undefined {
  if (run.isOver()) return undefined;
  try {
    const stored = getSessionDiagram(run.deps.db, run.session.id)?.graph;
    const kept = { before: mapBefore, changedPaths: changedPathsOf(changed) };
    saveMap(run, stored ? withBoxesAddedMeanwhile(prMap.output, stored, kept) : prMap.output);
    return prMap;
  } catch (e) {
    run.failSave(e);
    return undefined;
  }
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
}

async function storedBaseMap(run: RunDriver): Promise<FoundBaseMap | null | undefined> {
  try {
    return (await findBaseMap(run.deps, run.session)) ?? null;
  } catch (e) {
    run.fail(`Could not read the cached base map: ${errorMessage(e)}`);
    return undefined;
  }
}

interface BaseMapWork {
  agent: Cartographer;
  config: ReviewerConfig | undefined;
  step: 'base-map' | 'base-map-update';
}

type DrawnBaseMap = { map: BaseMap; usage: Usage } | { error: string };

async function updateMapOfMain(
  run: RunDriver,
  agent: Cartographer,
  config: ReviewerConfig | undefined,
  found: FoundBaseMap,
  prior: Usage,
): Promise<{ note: string } | undefined> {
  const base: BaseMapWork = { agent, config, step: 'base-map-update' };
  if (hasHadAllItsUpdates(found.map.graph)) return noteOn(await buildInFull(run, base, prior));

  const spec = applyAgentConfig(baseMapUpdateSpec(agent, found), config);
  const update = await runBaseMapAgent(
    run,
    base,
    spec,
    baseMapUpdatePrompt(run.session, found),
    prior,
  );
  if (!update || run.isOver()) return undefined;
  if (!('error' in update)) return noteOn(saveDrawnMap(run, update));

  const built = noteOn(await buildInFull(run, base, update.usage));
  const failed = `Updating the architecture map failed, so a full build was run instead: ${update.error}`;
  return built && { note: `${built.note} ${failed}` };
}

function noteOn(drawn: DrawnBaseMap | undefined): { note: string } | undefined {
  if (!drawn) return undefined;
  if ('error' in drawn)
    return { note: `The map of main could not be brought up to date: ${drawn.error}` };
  return { note: 'Run the Cartographer again to draw it on the new one.' };
}

async function buildInFull(
  run: RunDriver,
  base: BaseMapWork,
  prior: Usage,
): Promise<DrawnBaseMap | undefined> {
  const spec = applyAgentConfig(baseMapSpec(base.agent), base.config);
  const build = await runBaseMapAgent(run, base, spec, baseMapPrompt(run.session), prior);
  if (!build || run.isOver()) return undefined;
  if ('error' in build) return { error: `Base architecture map failed: ${build.error}` };
  return saveDrawnMap(run, build);
}

async function runBaseMapAgent(
  run: RunDriver,
  { step }: BaseMapWork,
  spec: AgentSpec<Diagram>,
  prompt: string,
  prior: Usage,
): Promise<Outcome<Diagram> | undefined> {
  const { exec, home } = run.deps;
  run.update(`step = ?`, step);
  try {
    return await withBaseCheckout(exec, home, run.session, String(run.id), (cwd) =>
      run.runAgent(spec, prompt, { prior, cwd, name: 'base-map' }),
    );
  } catch (e) {
    return { error: `Could not check out the base commit: ${errorMessage(e)}`, usage: prior };
  }
}

function saveDrawnMap(
  run: RunDriver,
  { output, usage }: { output: Diagram; usage: Usage },
): DrawnBaseMap {
  const { db, now } = run.deps;
  try {
    return { map: saveBaseMap(db, run.session, output, now().toISOString()), usage };
  } catch (e) {
    return { error: `Could not save the base map: ${errorMessage(e)}` };
  }
}
