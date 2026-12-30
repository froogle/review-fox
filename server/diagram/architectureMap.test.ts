import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCliRunner } from '../agents/cliRunner';
import type { SpawnAgent } from '../agents/spawn';
import { openDb } from '../infra/db';
import { type Exec, exec as realExec } from '../infra/exec';
import { type JsonObject, parseJson, readStoredJson } from '../infra/json';
import type { Session } from '../sessions/session';
import {
  fakeClaude,
  type FakeScript,
  loadTranscript,
  withResult,
  withSitesOn,
} from '../testing/fakeClaude';
import { fakeGitHub, fakePr } from '../testing/fakeGitHub';
import {
  createSessionAndWait,
  type FixtureRepo,
  listAgents,
  makeFixtureRepo,
  makeTempHome,
  runGit,
  waitUntil,
} from '../testing/fixtures';
import { testApp } from '../testing/testApp';
import { baseMapSpec, findBaseMap, saveBaseMap } from './architectureMap';
import { CARTOGRAPHER } from './cartographer';
import type { Diagram, DiagramNode } from './diagram';
import type { SessionDiagram } from './sessionDiagram';

// Spec §7 Caching: the base architecture map is cached per repo + base SHA; later sessions
// only compute the change-centric slice on top of it; Regenerate map forces a fresh base map.

let tmp: string;
let home: string;
let root: string;
let removeTmp: () => void;
let fixture: FixtureRepo;

const cartographerSample = loadTranscript('cartographer-sample');
const securitySample = loadTranscript('security-sample');
const otherComponents: DiagramNode[] = [
  'sessions',
  'reviews',
  'agents',
  'github',
  'git',
  'exports',
  'settings',
  'terminals',
].map((id) => ({
  id,
  label: id,
  kind: 'service',
  layer: 'routes',
  files: [`server/${id}.ts`],
  changed: false,
}));
const baseGraph: Diagram = {
  layers: [
    { id: 'routes', label: 'Routes' },
    { id: 'storage', label: 'Storage' },
  ],
  groups: [],
  nodes: [
    {
      id: 'http-app',
      label: 'Fastify app',
      kind: 'controller',
      layer: 'routes',
      files: ['server/app.ts'],
      changed: true,
    },
    {
      id: 'sqlite',
      label: 'SQLite',
      kind: 'db',
      layer: 'storage',
      files: ['server/db.ts'],
      changed: false,
    },
    ...otherComponents,
  ],
  edges: [{ from: 'http-app', to: 'sqlite', label: 'queries' }],
};
const redrawnGraph: Diagram = {
  ...baseGraph,
  nodes: baseGraph.nodes.map((node) => ({ ...node, label: `${node.label} redrawn` })),
};
const baseMapEvents = withResult(cartographerSample, { structured_output: baseGraph });
const redrawnEvents = withResult(cartographerSample, { structured_output: redrawnGraph });
const placedOnApp: Diagram = {
  layers: [],
  groups: [],
  nodes: [
    {
      id: 'http-app',
      label: 'Fastify app',
      kind: 'controller',
      layer: 'routes',
      files: ['feature.ts', 'feature-9.ts', 'feature-10.ts'],
      changed: true,
    },
  ],
  edges: [],
};
const placedOnAppEvents = withResult(cartographerSample, { structured_output: placedOnApp });
const malformedEvents = withResult(cartographerSample, {
  structured_output: { nodes: 'nope', edges: [] },
});

beforeEach(async () => {
  ({ tmp, home, root, remove: removeTmp } = makeTempHome());
  fixture = await makeFixtureRepo(tmp, join(root, 'widgets'), 8, {
    baseFiles: {
      'server/app.ts': 'export const app = 1;\n',
      'server/db.ts': 'export const db = 1;\n',
    },
  });
});

afterEach(() => {
  removeTmp();
});

const prGitHub = () =>
  fakeGitHub({
    prs: [8, 9, 10].map((number) =>
      fakePr({ number, author: 'bob', additions: 1, changedFiles: 1 }),
    ),
  });

const NOW = '2026-11-28T12:00:00.000Z';

const failingDiffFrom =
  (sha: string): Exec =>
  (cmd, args, opts) =>
    args[0] === 'diff' && args.includes(sha)
      ? Promise.reject(new Error('diff broke'))
      : realExec(cmd, args, opts);

const failingRevList: Exec = (cmd, args, opts) =>
  args[0] === 'rev-list' ? Promise.reject(new Error('rev-list broke')) : realExec(cmd, args, opts);

const system = (args: string[]) => args[args.indexOf('--append-system-prompt') + 1] ?? '';

interface AgentScripts {
  baseEvents?: JsonObject[];
  updateScript?: FakeScript;
  sliceEvents?: JsonObject[];
}

function setup({
  baseEvents = baseMapEvents,
  updateScript = { events: redrawnEvents },
  sliceEvents = placedOnAppEvents,
}: AgentScripts = {}) {
  const base = fakeClaude({ events: baseEvents });
  const update = fakeClaude(updateScript);
  const slice = fakeClaude({ events: sliceEvents });
  const security = fakeClaude({ events: securitySample });
  const baseCheckouts: string[] = [];
  const recordCheckedOutCommit = (cwd: string) => {
    baseCheckouts.push(execFileSync('git', ['rev-parse', 'HEAD'], { cwd }).toString().trim());
  };
  const spawn: SpawnAgent = (cmd, args, opts) => {
    const s = system(args);
    if (s.startsWith('You are building the base architecture map')) {
      recordCheckedOutCommit(opts.cwd);
      return base(cmd, args, opts);
    }
    if (s.startsWith('You are the Cartographer, bringing the base architecture map')) {
      recordCheckedOutCommit(opts.cwd);
      return update(cmd, args, opts);
    }
    if (s.startsWith('You are the Cartographer')) return slice(cmd, args, opts);
    return security(cmd, args, opts);
  };
  const git = { exec: realExec };
  const openedTerminals: string[] = [];
  const app = testApp({
    home,
    roots: [root],
    github: prGitHub(),
    exec: (cmd, args, opts) => git.exec(cmd, args, opts),
    runner: createCliRunner({ spawn, userHome: '/home/user' }),
    now: () => new Date(NOW),
    terminals: {
      open: (name) => {
        openedTerminals.push(name);
        return Promise.resolve();
      },
    },
  });
  return { app, base, update, slice, git, baseCheckouts, openedTerminals };
}

type App = FastifyInstance;

async function open(app: App, pr = 8) {
  await app.inject({ method: 'POST', url: '/api/repos/open', payload: { path: fixture.path } });
  return createSessionAndWait(app, fixture.path, pr);
}

async function cartographerDone(app: App, sessionId: number, previousRunId = 0) {
  for (let i = 0; i < 300; i++) {
    const runs = await listAgents(app, sessionId);
    const run = runs.find((r) => r.agentKey === 'cartographer');
    if (
      run !== undefined &&
      run.id > previousRunId &&
      (run.status === 'done' || run.status === 'error')
    )
      return run;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('cartographer never finished');
}

async function mapSession(app: App, pr = 8) {
  const session = await open(app, pr);
  await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/review` });
  const run = await cartographerDone(app, session.id);
  return { session, run };
}

async function closeAndMapAgain(app: App, sessionId: number, pr = 8) {
  await app.inject({ method: 'POST', url: `/api/sessions/${sessionId}/close` });
  return mapSession(app, pr);
}

async function publishPrFromMain(pr: number) {
  const seed = join(tmp, 'seed');
  await runGit(seed, 'checkout', '-b', `feature-${pr}`, 'main');
  writeFileSync(join(seed, `feature-${pr}.ts`), 'export const feature = 1;\n');
  await runGit(seed, 'add', '.');
  await runGit(seed, 'commit', '-m', `feature ${pr}`);
  await runGit(seed, 'push', join(tmp, 'origin.git'), `feature-${pr}:refs/pull/${pr}/head`);
}

const publishPr9FromMain = () => publishPrFromMain(9);

async function commitOnMain(change: (seed: string) => void) {
  const seed = join(tmp, 'seed');
  await runGit(seed, 'checkout', 'main');
  change(seed);
  await runGit(seed, 'add', '-A');
  await runGit(seed, 'commit', '-m', 'change main');
  await runGit(seed, 'push', join(tmp, 'origin.git'), 'main');
}

const changeAppAndAddRoutes = (seed: string) => {
  writeFileSync(join(seed, 'server/app.ts'), 'export const app = 2;\n');
  writeFileSync(join(seed, 'server/routes.ts'), 'export const routes = 1;\n');
};

const changeDb = (seed: string) => {
  writeFileSync(join(seed, 'server/db.ts'), 'export const db = 2;\n');
};

const addNewFiles = (seed: string, count: number) => {
  for (let i = 0; i < count; i++)
    writeFileSync(join(seed, `server/new-${i}.ts`), 'export const added = 1;\n');
};

const driftPastAFifth = (seed: string) => {
  changeAppAndAddRoutes(seed);
  changeDb(seed);
};

async function foundFor(session: Session) {
  const db = openDb(home);
  const found = await findBaseMap({ db, exec: realExec }, session);
  db.close();
  return found;
}

function baseMapSection(slicePrompt = '') {
  const section = slicePrompt.slice(slicePrompt.indexOf('## Base architecture map'));
  const [intro, insideFence = ''] = section.split(/<\/?base-architecture-map>/, 2);
  return { intro, map: parseJson(insideFence) };
}

describe('base architecture map cache', () => {
  it('builds the base map once, then later sessions on the same base only compute the slice', async () => {
    const { app, base, slice, baseCheckouts } = setup();
    const first = await mapSession(app);
    expect(first.run).toMatchObject({ status: 'done', error: null, step: 'slice' });

    // First session: a base-map run at the base SHA, then the slice on top of it.
    expect(base.calls).toHaveLength(1);
    const [baseCall] = base.calls;
    if (!baseCall) throw new Error('no base-map run');
    // The cached, repo-wide map is built in a temporary checkout of the BASE commit, never the
    // PR head (which the PR author controls), and that checkout is removed afterwards.
    expect(baseCall.cwd).not.toBe(first.session.worktreePath);
    expect(baseCall.cwd.startsWith(home)).toBe(true);
    expect(baseCheckouts).toEqual([fixture.baseSha]);
    expect(existsSync(baseCall.cwd)).toBe(false);
    expect(
      execFileSync('git', ['worktree', 'list'], { cwd: fixture.path }).toString(),
    ).not.toContain(baseCall.cwd);
    expect(baseCall.stdin).toContain(fixture.baseSha);
    expect(baseCall.stdin).not.toContain('feature.ts');
    expect(slice.calls).toHaveLength(1);
    const [sliceCall] = slice.calls;
    if (!sliceCall) throw new Error('no slice run');
    const slicePrompt = sliceCall.stdin;
    expect(slicePrompt).toMatch(/^Map the system around pull request #8\./);
    expect(slicePrompt).toContain('<base-architecture-map');
    expect(slicePrompt).toContain('"id":"sqlite"');
    expect(slicePrompt).toContain('{"id":"storage","label":"Storage"}'); // its layers, to reuse
    expect(system(sliceCall.args)).toMatch(/base architecture map/);
    expect(system(sliceCall.args)).toMatch(/copied from the map/);
    // The base map is asked for the project's own layers and feature groups (#23).
    expect(system(baseCall.args)).toMatch(/ordered from the user-facing side/);
    expect(system(baseCall.args)).toMatch(/feature groups/);
    expect(system(baseCall.args)).toMatch(/up to 3 `sites`/);
    // Both runs' cost is the Cartographer run's cost.
    expect(first.run.costUsd).toBeCloseTo(2 * 0.00547089, 8);
    // The session diagram is the slice, not the base map.
    const diagram = (
      await app.inject({ method: 'GET', url: `/api/sessions/${first.session.id}/diagram` })
    ).json<SessionDiagram>();
    expect(diagram.graph.nodes.map((node) => node.id)).toEqual(['http-app', 'sqlite']);

    // A later session with the same base reuses the cached map: only the slice runs.
    const second = await closeAndMapAgain(app, first.session.id);
    expect(second.run.status).toBe('done');
    expect(base.calls).toHaveLength(1);
    expect(slice.calls).toHaveLength(2);
    const mapIn = (prompt = '') => prompt.slice(prompt.indexOf('## Base architecture map'));
    const cachedMap = mapIn(slice.calls[1]?.stdin);
    expect(cachedMap).toContain('"id":"sqlite"');
    expect(mapIn(slicePrompt)).toBe(cachedMap);
    expect(second.run.costUsd).toBeCloseTo(0.00547089, 8);
    await app.close();
  });

  it('keeps the cached map across a server restart', async () => {
    const one = setup();
    const first = await mapSession(one.app);
    await one.app.inject({ method: 'POST', url: `/api/sessions/${first.session.id}/close` });
    await one.app.close();

    const two = setup();
    await mapSession(two.app);
    expect(two.base.calls).toHaveLength(0);
    expect(two.slice.calls).toHaveLength(1);
    await two.app.close();
  });

  it('Regenerate map forces a fresh base map; a plain retry reuses the cache', async () => {
    const { app, base, slice } = setup();
    const { session, run } = await mapSession(app);

    const retry = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/cartographer/run`,
    });
    expect(retry.statusCode).toBe(200);
    const retried = await cartographerDone(app, session.id, run.id);
    expect(base.calls).toHaveLength(1);

    const regen = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/agents/cartographer/run`,
      payload: { regenerateBaseMap: true },
    });
    expect(regen.statusCode).toBe(200);
    expect((await cartographerDone(app, session.id, retried.id)).status).toBe('done');
    expect(base.calls).toHaveLength(2);
    expect(slice.calls).toHaveLength(3);
    await app.close();
  });

  it('reuses a map built for an ancestor of the new base', async () => {
    const { app, base } = setup();
    const first = await mapSession(app);

    await publishPr9FromMain();
    const nine = await mapSession(app, 9);
    expect(nine.session.baseSha).not.toBe(first.session.baseSha);
    expect(base.calls).toHaveLength(1);
    await app.close();
  });

  it("gives a slice link an ancestor's call sites in files unchanged since, and none in files main changed", async () => {
    const readme = { file: 'README.md', line: 1 };
    const changedOnMain = { file: 'server/db.ts', line: 1 };
    const { app } = setup({
      baseEvents: withSitesOn(cartographerSample, 'http-app', 'sessions', [readme, changedOnMain]),
    });
    const link = async (sessionId: number) =>
      (await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/diagram` }))
        .json<SessionDiagram>()
        .graph.edges.find((e) => e.from === 'http-app' && e.to === 'sessions');
    const eight = await mapSession(app);

    await commitOnMain(changeDb);
    await publishPr9FromMain();
    const nine = await mapSession(app, 9);

    expect(await link(eight.session.id)).toMatchObject({ sites: [readme, changedOnMain] });
    expect(await link(nine.session.id)).toMatchObject({ sites: [readme] });
    await app.close();
  });

  it('rebuilds a cached map that predates the current map contract (#28): no layers and groups, or an older version', async () => {
    const { app, base } = setup();
    const first = await mapSession(app);
    expect(base.calls).toHaveLength(1);
    const db = openDb(home);
    const rewrite = (f: (g: JsonObject) => JsonObject) => {
      const row = db
        .prepare<[], { g: string }>('SELECT graph_json AS g FROM architecture_maps')
        .get();
      if (!row) throw new Error('no cached map');
      db.prepare('UPDATE architecture_maps SET graph_json = ?').run(
        JSON.stringify(f(readStoredJson<JsonObject>(row.g))),
      );
    };

    // A map cached before #23: no layers or groups (and no version).
    rewrite(({ layers: _l, groups: _g, version: _v, ...old }) => old);
    const second = await closeAndMapAgain(app, first.session.id);
    expect(base.calls).toHaveLength(2);

    // A #23 map (layers, but no contract version): also rebuilt, for the newer prompt guidance.
    rewrite(({ version: _v, ...old }) => old);
    const third = await closeAndMapAgain(app, second.session.id);
    expect(base.calls).toHaveLength(3);

    // A #28 map (version 2, groups one level deep): rebuilt for nested groups (#35).
    rewrite((old) => ({ ...old, version: 2 }));
    const fourth = await closeAndMapAgain(app, third.session.id);
    expect(base.calls).toHaveLength(4);

    // A current map is reused.
    await closeAndMapAgain(app, fourth.session.id);
    expect(base.calls).toHaveLength(4);
    db.close();
    await app.close();
  }, 20_000);

  it('asks for a config & i18n layer, groups by page or feature, and a why per edge (#28)', async () => {
    const { app, base } = setup();
    await mapSession(app);
    const args = base.calls[0]?.args ?? [];
    const s = system(args);
    expect(s).toMatch(/locales/);
    expect(s).toMatch(/Config & i18n/);
    expect(s).toMatch(/not in the UI layer/);
    expect(s).toMatch(/page, screen or route/);
    expect(s).toMatch(/bounded context/);
    expect(s).toMatch(/`parent`/);
    expect(s).toMatch(/high-level/);
    expect(s).toMatch(/`why`/);
    const schema = parseJson(args[args.indexOf('--json-schema') + 1] ?? '');
    expect(schema).toMatchObject({
      properties: { edges: { items: { properties: { why: { type: 'string' } } } } },
    });
    expect(schema).toMatchObject({
      properties: { groups: { items: { properties: { parent: { type: 'string' } } } } },
    });
    await app.close();
  });

  it('saves a base map without a link to a node it does not list', async () => {
    const dangling = {
      ...baseGraph,
      edges: [...baseGraph.edges, { from: 'http-app', to: 'ghost' }],
    };
    const { app } = setup({
      baseEvents: withResult(cartographerSample, { structured_output: dangling }),
    });
    const { run } = await mapSession(app);
    expect(run).toMatchObject({ status: 'done', error: null });
    const db = openDb(home);
    const row = db
      .prepare<[], { g: string }>('SELECT graph_json AS g FROM architecture_maps')
      .get();
    db.close();
    if (!row) throw new Error('no cached map');
    expect(readStoredJson<JsonObject>(row.g)['edges']).toEqual(baseGraph.edges);
    await app.close();
  });

  it('reports a failed base map as the step that failed, without running the slice', async () => {
    const { app, slice } = setup({ baseEvents: malformedEvents });
    const { run } = await mapSession(app);
    expect(run).toMatchObject({ status: 'error', step: 'base-map' });
    expect(run.error).toMatch(/^Base architecture map failed: Output does not match the schema/);
    expect(slice.calls).toHaveLength(0);
    await app.close();
  });

  describe('when a write fails (#46)', () => {
    let rejections: unknown[];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    beforeEach(() => {
      rejections = [];
      process.on('unhandledRejection', onRejection);
    });
    afterEach(() => {
      process.off('unhandledRejection', onRejection);
      vi.restoreAllMocks();
    });

    async function reviewWith(trigger: string) {
      const { app, slice } = setup();
      const session = await open(app);
      const db = openDb(home);
      db.exec(trigger);
      await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/review` });
      return { app, slice, db, session };
    }

    it('fails the run when the base map cannot be saved', async () => {
      const { app, slice, db, session } = await reviewWith(
        `CREATE TRIGGER no_base_maps BEFORE INSERT ON architecture_maps
         BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
      );
      const run = await cartographerDone(app, session.id);
      expect(run).toMatchObject({ status: 'error', step: 'base-map' });
      expect(run.error).toContain('Could not save the base map');
      expect(run.error).toContain('disk full');
      expect(slice.calls).toHaveLength(0);
      await app.close();
      await new Promise((r) => setImmediate(r));
      expect(rejections).toEqual([]);
      db.close();
    });

    it('fails the run when anything else in it throws', async () => {
      const { app, db, session } = await reviewWith(
        `CREATE TRIGGER no_base_map_step BEFORE UPDATE OF step ON agent_runs
         WHEN NEW.step = 'base-map'
         BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
      );
      const run = await cartographerDone(app, session.id);
      expect(run.status).toBe('error');
      expect(run.error).toContain('disk full');
      await app.close();
      await new Promise((r) => setImmediate(r));
      expect(rejections).toEqual([]);
      db.close();
    });

    it('keeps the server up when even the failed run cannot be saved', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { app, db, session } = await reviewWith(
        `CREATE TRIGGER no_base_maps BEFORE INSERT ON architecture_maps
         BEGIN SELECT RAISE(ABORT, 'disk full'); END;
         CREATE TRIGGER no_failed_runs BEFORE UPDATE OF status ON agent_runs
         WHEN NEW.status = 'error'
         BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
      );
      for (let i = 0; i < 300 && logged.mock.calls.length === 0 && rejections.length === 0; i++)
        await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setImmediate(r));
      expect(rejections).toEqual([]);
      const get = await app.inject({ method: 'GET', url: `/api/sessions/${session.id}` });
      expect(get.statusCode).toBe(200);
      await app.close();
      db.close();
    });
  });
});

describe("drift of a map built for an ancestor of the PR's base", () => {
  it('does not count a component whose files main deleted when it limits the drift', async () => {
    const { app, base } = setup();
    await mapSession(app);
    await commitOnMain((seed) => {
      changeAppAndAddRoutes(seed);
      addNewFiles(seed, 8);
      rmSync(join(seed, 'server/db.ts'));
    });
    await publishPr9FromMain();

    const nine = await mapSession(app, 9);

    expect(nine.run.status).toBe('done');
    expect(base.calls).toHaveLength(2);
    await app.close();
  });

  it('leaves a file deleted on main out of the map the slice is drawn on', async () => {
    const { app, slice } = setup();
    await mapSession(app);
    await commitOnMain((seed) => {
      rmSync(join(seed, 'server/db.ts'));
    });
    await publishPr9FromMain();

    await mapSession(app, 9);

    const slicePrompt = slice.calls[1]?.stdin;
    expect(slicePrompt).toContain('server/app.ts');
    expect(slicePrompt).not.toContain('server/db.ts');
    await app.close();
  });

  it('reuses a map when a fifth of it drifted, and tells the slice which part', async () => {
    const { app, base, update, slice } = setup();
    await mapSession(app);
    await commitOnMain(changeAppAndAddRoutes);
    await publishPr9FromMain();

    await mapSession(app, 9);

    expect(base.calls).toHaveLength(1);
    expect(update.calls).toHaveLength(0);
    const { intro, map } = baseMapSection(slice.calls[1]?.stdin);
    expect(map).toMatchObject({
      drift: { components: ['http-app'], newFiles: ['server/routes.ts'] },
    });
    expect(intro).toMatch(/links of those components may be out of date/i);
    await app.close();
  });

  it('keeps a new file named after the closing tag inside the fence', async () => {
    const { app, slice } = setup();
    await mapSession(app);
    await commitOnMain((seed) => {
      mkdirSync(join(seed, 'server/<'));
      writeFileSync(join(seed, 'server/</base-architecture-map>.ts'), 'export const x = 1;\n');
    });
    await publishPr9FromMain();

    await mapSession(app, 9);

    expect(baseMapSection(slice.calls[1]?.stdin).map).toMatchObject({
      drift: { newFiles: ['server/</base_architecture_map>.ts'] },
    });
    await app.close();
  });

  it('gives the slice no warning about a map from an ancestor when nothing drifted', async () => {
    const { app, slice } = setup();
    await mapSession(app);
    await publishPr9FromMain();

    await mapSession(app, 9);

    const { intro, map } = baseMapSection(slice.calls[1]?.stdin);
    expect(map).not.toHaveProperty('drift');
    expect(intro).not.toMatch(/may be out of date/);
    await app.close();
  });

  it('builds the map again when git cannot say what changed since it was drawn', async () => {
    const { app, base, git } = setup();
    const eight = await mapSession(app);
    await publishPr9FromMain();
    git.exec = failingDiffFrom(eight.session.baseSha);

    const nine = await mapSession(app, 9);

    expect(nine.run).toMatchObject({ status: 'done', error: null });
    expect(base.calls).toHaveLength(2);
    await app.close();
  });
});

describe('updating a map when more than a fifth of it drifted', () => {
  async function mapThenDriftPastAFifth(app: App) {
    const eight = await mapSession(app);
    await commitOnMain(driftPastAFifth);
    await publishPr9FromMain();
    return eight;
  }

  const hangingUpdate = { events: redrawnEvents.slice(0, 1), hang: true };

  async function mapUntilTheUpdateHangs({ app, update }: ReturnType<typeof setup>) {
    await mapThenDriftPastAFifth(app);
    const nine = await open(app, 9);
    await app.inject({ method: 'POST', url: `/api/sessions/${nine.id}/review` });
    await waitUntil(() => update.calls.length === 1);
    return nine;
  }

  async function changedBoxFiles(app: App, sessionId: number) {
    const res = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/diagram` });
    return res.json<SessionDiagram>().graph.nodes.find((node) => node.changed)?.files;
  }

  it("has the PR's finished map to read while the map of main is still being updated", async () => {
    const agents = setup({ updateScript: hangingUpdate });
    const { app } = agents;

    const nine = await mapUntilTheUpdateHangs(agents);

    const run = (await listAgents(app, nine.id)).find((r) => r.agentKey === 'cartographer');
    expect(run).toMatchObject({ status: 'working', step: 'base-map-update' });
    expect(await changedBoxFiles(app, nine.id)).toEqual(['server/app.ts', 'feature-9.ts']);
    await app.inject({ method: 'POST', url: `/api/sessions/${nine.id}/close` });
    await app.close();
  });

  it("opens the update's own terminal while it runs", async () => {
    const agents = setup({ updateScript: hangingUpdate });
    const { app, openedTerminals } = agents;
    const nine = await mapUntilTheUpdateHangs(agents);

    const url = `/api/sessions/${nine.id}/agents/cartographer/terminal`;
    await app.inject({ method: 'POST', url });

    expect(openedTerminals).toEqual([expect.stringMatching(/^review-9-base-map-/)]);
    await app.inject({ method: 'POST', url: `/api/sessions/${nine.id}/close` });
    await app.close();
  });

  it("says in the finished run that the PR's map was drawn on an older map of main", async () => {
    const { app } = setup();
    await mapThenDriftPastAFifth(app);

    const nine = await mapSession(app, 9);

    expect(nine.run).toMatchObject({ status: 'done', step: 'base-map-update' });
    expect(nine.run.error).toBe(
      'This map was drawn on an older map of main, so some links may be out of date. Run the Cartographer again to draw it on the new one.',
    );
    await app.close();
  });

  it("updates the map of main even when the PR's agent failed", async () => {
    const { app, update } = setup({ sliceEvents: malformedEvents });
    await mapThenDriftPastAFifth(app);

    const nine = await mapSession(app, 9);

    expect(update.calls).toHaveLength(1);
    expect((await foundFor(nine.session))?.map.baseSha).toBe(nine.session.baseSha);
    expect(nine.run.error).toMatch(/^The map may miss what this change adds.* older map of main/s);
    await app.close();
  });

  it('still runs an update when as many drifted as the map has components', async () => {
    const { app, base, update } = setup();
    await mapSession(app);
    await commitOnMain((seed) => {
      changeAppAndAddRoutes(seed);
      addNewFiles(seed, 8);
    });
    await publishPr9FromMain();

    const nine = await mapSession(app, 9);

    expect(nine.run.status).toBe('done');
    expect(update.calls).toHaveLength(1);
    expect(base.calls).toHaveLength(1);
    await app.close();
  });

  it('does not count a component whose files main deleted in the fifth', async () => {
    const { app, update } = setup();
    await mapSession(app);
    await commitOnMain((seed) => {
      changeAppAndAddRoutes(seed);
      rmSync(join(seed, 'server/db.ts'));
    });
    await publishPr9FromMain();

    await mapSession(app, 9);

    expect(update.calls).toHaveLength(1);
    await app.close();
  });

  it('adds up small moves of main until together they are more than a fifth', async () => {
    const { app, update } = setup();
    await mapSession(app);

    await commitOnMain(changeAppAndAddRoutes);
    await publishPrFromMain(9);
    await mapSession(app, 9);
    expect(update.calls).toHaveLength(0);

    await commitOnMain(changeDb);
    await publishPrFromMain(10);
    await mapSession(app, 10);
    expect(update.calls).toHaveLength(1);
    await app.close();
  });

  it('runs the update in a checkout of the base, and names no file of the PR', async () => {
    const { app, update, baseCheckouts } = setup();
    const eight = await mapThenDriftPastAFifth(app);

    const nine = await mapSession(app, 9);

    expect(baseCheckouts).toEqual([eight.session.baseSha, nine.session.baseSha]);
    expect(update.calls[0]?.stdin).toContain('server/routes.ts');
    expect(update.calls[0]?.stdin).not.toContain('feature-9.ts');
    await app.close();
  });

  it('saves the updated map at the new base, with the components that did not drift as they were', async () => {
    const { app } = setup();
    const eight = await mapThenDriftPastAFifth(app);
    const before = await foundFor(eight.session);

    const nine = await mapSession(app, 9);

    const after = await foundFor(nine.session);
    const componentsIn = (found: typeof after, ids: string[]) =>
      found?.map.graph.nodes.filter((node) => ids.includes(node.id));
    const undriftedIds = otherComponents.map((node) => node.id);
    expect(after?.map.baseSha).toBe(nine.session.baseSha);
    expect(componentsIn(after, ['http-app', 'sqlite'])).toMatchObject([
      { label: 'Fastify app redrawn' },
      { label: 'SQLite redrawn' },
    ]);
    expect(componentsIn(after, undriftedIds)).toEqual(componentsIn(before, undriftedIds));
    await app.close();
  });

  it("counts the update's tokens in the run's total", async () => {
    const { app } = setup();
    await mapThenDriftPastAFifth(app);

    const nine = await mapSession(app, 9);

    const outputTokensPerAgent = 2897;
    expect(nine.run.outputTokens).toBe(2 * outputTokensPerAgent);
    await app.close();
  });

  it("runs the update on the model the repo's config gives the Cartographer", async () => {
    const { app, update } = setup();
    await mapSession(app);
    await commitOnMain((seed) => {
      driftPastAFifth(seed);
      mkdirSync(join(seed, '.pr-review'));
      writeFileSync(
        join(seed, '.pr-review/config.json'),
        JSON.stringify({ reviewers: { cartographer: { model: 'haiku' } } }),
      );
    });
    await publishPr9FromMain();

    await mapSession(app, 9);

    const args = update.calls[0]?.args ?? [];
    expect(args[args.indexOf('--model') + 1]).toBe('haiku');
    await app.close();
  });

  it('builds in full on Regenerate map, even when an update is due', async () => {
    const { app, base, update } = setup();
    await mapThenDriftPastAFifth(app);
    const nine = await open(app, 9);

    await app.inject({
      method: 'POST',
      url: `/api/sessions/${nine.id}/agents/cartographer/run`,
      payload: { regenerateBaseMap: true },
    });
    await cartographerDone(app, nine.id);

    expect(base.calls).toHaveLength(2);
    expect(update.calls).toHaveLength(0);
    await app.close();
  });

  it('builds in full at the new base when the update fails, and says why in the finished run', async () => {
    const { app, base, update } = setup({ updateScript: { events: malformedEvents } });
    await mapThenDriftPastAFifth(app);

    const nine = await mapSession(app, 9);

    expect(nine.run.status).toBe('done');
    expect(nine.run.error).toMatch(
      /Updating the architecture map failed, so a full build was run instead: Output does not match the schema/,
    );
    expect(update.calls).toHaveLength(1);
    expect(base.calls).toHaveLength(2);
    expect((await foundFor(nine.session))?.map.baseSha).toBe(nine.session.baseSha);
    await app.close();
  });

  it("counts a failed update's tokens in the run's total, with the full build's", async () => {
    const { app } = setup({ updateScript: { events: malformedEvents } });
    await mapThenDriftPastAFifth(app);

    const nine = await mapSession(app, 9);

    const outputTokensPerAgent = 2897;
    expect(nine.run.outputTokens).toBe(3 * outputTokensPerAgent);
    await app.close();
  });

  const failingBaseCheckout: Exec = (cmd, args, opts) =>
    args[1] === 'add' && args.some((arg) => arg.includes('base-map-'))
      ? Promise.reject(new Error('disk full'))
      : realExec(cmd, args, opts);

  it.each([
    {
      when: 'the full build after a failed update fails too',
      exec: realExec,
      why: 'Base architecture map failed: Output does not match',
    },
    {
      when: 'the base commit cannot be checked out',
      exec: failingBaseCheckout,
      why: 'Could not check out the base commit: disk full',
    },
  ])("keeps the PR's map and the old map of main, and says why, when $when", async (broken) => {
    const before = setup();
    const eight = await mapThenDriftPastAFifth(before.app);
    await before.app.close();
    const { app, git } = setup({
      baseEvents: malformedEvents,
      updateScript: { events: malformedEvents },
    });
    git.exec = broken.exec;

    const nine = await mapSession(app, 9);

    expect(nine.run).toMatchObject({ status: 'done', verdict: 'clean' });
    expect(nine.run.error).toContain('The map of main could not be brought up to date');
    expect(nine.run.error).toContain(broken.why);
    expect(await changedBoxFiles(app, nine.session.id)).toEqual(['server/app.ts', 'feature-9.ts']);
    expect((await foundFor(nine.session))?.map.baseSha).toBe(eight.session.baseSha);
    await app.close();
  });

  function watchBaseCheckouts(git: { exec: Exec }) {
    const watched = { added: 0, cleanedUp: false };
    let ownPruneIsNext = false;
    git.exec = async (cmd, args, opts) => {
      const command = args.slice(0, 2).join(' ');
      const isBaseCheckout = args.some((arg) => arg.includes('base-map-'));
      const isOwnPrune = ownPruneIsNext && command === 'worktree prune';
      if (isOwnPrune) ownPruneIsNext = false;
      if (isBaseCheckout && command === 'worktree add') watched.added++;

      const result = await realExec(cmd, args, opts);

      if (isBaseCheckout && command === 'worktree remove') ownPruneIsNext = true;
      if (isOwnPrune) watched.cleanedUp = true;
      return result;
    };
    return watched;
  }

  it('starts no full build when the session is closed during the update', async () => {
    const { app, update, git } = setup({ updateScript: hangingUpdate });
    await mapThenDriftPastAFifth(app);
    const nine = await open(app, 9);
    const baseCheckouts = watchBaseCheckouts(git);
    await app.inject({ method: 'POST', url: `/api/sessions/${nine.id}/review` });
    await waitUntil(() => update.calls.length === 1);

    await app.inject({ method: 'POST', url: `/api/sessions/${nine.id}/close` });
    await waitUntil(() => baseCheckouts.cleanedUp);

    expect(update.killed).toHaveLength(1);
    expect(baseCheckouts.added).toBe(1);
    await app.close();
  });
});

describe('building in full after ten updates', () => {
  const addFilesPastAFifth = (seed: string) => {
    addNewFiles(seed, 3);
  };

  function setUpdateCount(session: Session, count: number) {
    const db = openDb(home);
    db.prepare(
      `UPDATE architecture_maps SET graph_json = json_set(graph_json, '$.updates', ?)
       WHERE base_sha = ?`,
    ).run(count, session.baseSha);
    db.close();
  }

  const updateCount = async (session: Session) => (await foundFor(session))?.map.graph.updates;

  it('counts the first update of a map stored without a count', async () => {
    const { app, update } = setup();
    const eight = await mapSession(app);
    expect(await updateCount(eight.session)).toBeUndefined();
    await commitOnMain(addFilesPastAFifth);
    await publishPr9FromMain();

    const nine = await mapSession(app, 9);

    expect(update.calls).toHaveLength(1);
    expect(await updateCount(nine.session)).toBe(1);
    await app.close();
  });

  it('runs the tenth update, then builds in full and drops the count when the next is due', async () => {
    const { app, base, update } = setup();
    const eight = await mapSession(app);
    setUpdateCount(eight.session, 9);

    await commitOnMain(addFilesPastAFifth);
    await publishPrFromMain(9);
    const nine = await mapSession(app, 9);
    expect(update.calls).toHaveLength(1);
    expect(await updateCount(nine.session)).toBe(10);

    await commitOnMain(driftPastAFifth);
    await publishPrFromMain(10);
    const ten = await mapSession(app, 10);
    expect(ten.run.status).toBe('done');
    expect(update.calls).toHaveLength(1);
    expect(base.calls).toHaveLength(2);
    expect(await updateCount(ten.session)).toBeUndefined();
    await app.close();
  });

  it('runs no agent for a map with ten updates while little has drifted', async () => {
    const { app, base, update } = setup();
    const eight = await mapSession(app);
    setUpdateCount(eight.session, 10);
    await commitOnMain(changeAppAndAddRoutes);
    await publishPr9FromMain();

    await mapSession(app, 9);

    expect(update.calls).toHaveLength(0);
    expect(base.calls).toHaveLength(1);
    await app.close();
  });
});

describe('which map is reused when the base has none of its own', () => {
  const EARLIER = '2026-11-27T12:00:00.000Z';

  const mainTip = () => runGit(join(tmp, 'seed'), 'rev-parse', 'main');

  const changeApp = (seed: string) => {
    writeFileSync(join(seed, 'server/app.ts'), 'export const app = 2;\n');
  };

  function saveMapAt(session: Session, baseSha: string, createdAt: string) {
    const db = openDb(home);
    saveBaseMap(db, { ...session, baseSha }, baseGraph, createdAt);
    db.close();
  }

  function makeOldFormat(baseSha: string) {
    const db = openDb(home);
    db.prepare(
      `UPDATE architecture_maps SET graph_json = json_set(graph_json, '$.version', 3)
       WHERE base_sha = ?`,
    ).run(baseSha);
    db.close();
  }

  it('reuses a map from 60 commits back when little has drifted', async () => {
    const { app } = setup();
    const seed = join(tmp, 'seed');
    const drawnAt = await mainTip();
    await runGit(seed, 'checkout', 'main');
    for (let i = 0; i < 59; i++)
      await runGit(seed, 'commit', '--allow-empty', '-m', 'nothing changed');
    await commitOnMain(changeApp);
    await publishPr9FromMain();
    const nine = await open(app, 9);
    saveMapAt(nine, drawnAt, NOW);

    const found = await foundFor(nine);

    expect(found?.map.baseSha).toBe(drawnAt);
    expect(found?.drift).toEqual({ components: ['http-app'], newFiles: [] });
    await app.close();
  });

  it('reuses the map of the nearer ancestor, even when the other was saved later', async () => {
    const { app } = setup();
    const nearer = await mainTip();
    await commitOnMain(changeApp);
    await publishPr9FromMain();
    const nine = await open(app, 9);
    saveMapAt(nine, nearer, EARLIER);
    saveMapAt(nine, fixture.baseSha, NOW);

    expect((await foundFor(nine))?.map.baseSha).toBe(nearer);
    await app.close();
  });

  it('does not reuse a map drawn at a commit that is not an ancestor, or no longer exists', async () => {
    const { app } = setup();
    const eight = await open(app);
    await publishPr9FromMain();
    const nine = await open(app, 9);
    saveMapAt(nine, '1'.repeat(40), EARLIER);
    saveMapAt(nine, eight.headSha, NOW);

    expect(await foundFor(nine)).toBeUndefined();
    await app.close();
  });

  it('skips an old-format map for a current one further back', async () => {
    const { app } = setup();
    const nearer = await mainTip();
    await commitOnMain(changeApp);
    await publishPr9FromMain();
    const nine = await open(app, 9);
    saveMapAt(nine, fixture.baseSha, EARLIER);
    saveMapAt(nine, nearer, NOW);
    makeOldFormat(nearer);

    expect((await foundFor(nine))?.map.baseSha).toBe(fixture.baseSha);
    await app.close();
  });

  it("builds the map again when git cannot list the base's ancestors", async () => {
    const { app, base, git } = setup();
    await mapSession(app);
    await publishPr9FromMain();
    git.exec = failingRevList;

    const nine = await mapSession(app, 9);

    expect(nine.run).toMatchObject({ status: 'done', error: null });
    expect(base.calls).toHaveLength(2);
    await app.close();
  });
});

describe('base map prompt: call sites (#175)', () => {
  const sitesStep =
    baseMapSpec(CARTOGRAPHER)
      .systemPrompt.split('\n')
      .find((l) => l.startsWith('5. ')) ?? '';

  it("step 5 asks to Grep every edge's call sites, from Grep lines only, never guessed, at least one when found, left out when none", () => {
    expect(sitesStep).toMatch(/every edge/i);
    expect(sitesStep).toMatch(/Grep/);
    expect(sitesStep).toMatch(/`sites`/);
    expect(sitesStep).toMatch(/only from lines Grep/i);
    expect(sitesStep).toMatch(/never guess/i);
    expect(sitesStep).toMatch(/at least one/i);
    expect(sitesStep).toMatch(/leave `sites` out/i);
  });
});
