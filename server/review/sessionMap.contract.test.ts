import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';

import { collect } from '../testing/fixtures';
import { openReviewSession, type ReviewSession } from '../testing/reviewApi.contract.fixtures';
import {
  type AgentEvent,
  type AgentHandle,
  type AgentInput,
  type AgentRunner,
  type AgentSpec,
  createReviewApi,
  type Diagram,
  type DiagramLayout,
  type ReviewApi,
  type SessionMapView,
  type Usage,
} from './api';

let opened: ReviewSession | undefined;

afterEach(async () => {
  await opened?.close();
  opened = undefined;
});

const USAGE: Usage = {
  inputTokens: 10,
  freshInputTokens: 10,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 5,
  numTurns: 1,
  costUsd: null,
};

const GRAPH: Diagram = {
  layers: [
    { id: 'app', label: 'App' },
    { id: 'data', label: 'Data' },
  ],
  groups: [],
  nodes: [
    {
      id: 'feature',
      label: 'Feature',
      kind: 'service',
      layer: 'app',
      files: ['feature.ts'],
      changed: true,
    },
    {
      id: 'readme',
      label: 'Readme',
      kind: 'model',
      layer: 'data',
      files: ['README.md'],
      changed: false,
    },
  ],
  edges: [{ from: 'feature', to: 'readme', label: 'reads', why: 'It reads the readme.' }],
};

const finding = (title: string) => ({
  severity: 'major',
  file: 'feature.ts',
  line: 1,
  title,
  body: `${title}: details.`,
});

const mapRunner: AgentRunner = {
  provider: 'map-provider',
  start<T>(spec: AgentSpec<T>, _input: AgentInput): AgentHandle<T> {
    async function* events(): AsyncGenerator<AgentEvent<T>> {
      yield { type: 'status', status: 'working' };
      const read = spec.readOutput(
        spec.key === 'cartographer'
          ? GRAPH
          : { summary: 'S.', findings: [finding('Injection'), finding('Secret')], rulesUsed: [] },
      );
      if ('problem' in read) {
        yield { type: 'status', status: 'error', error: read.problem };
        return;
      }
      yield { type: 'result', output: read.output, usage: USAGE, model: 'map-model' };
      yield { type: 'status', status: 'done' };
    }
    return { events: events() };
  },
  cancel: () => {},
};

async function openApi() {
  opened = await openReviewSession();
  const api = createReviewApi({ ...opened.options, runner: mapRunner });
  return { api, session: opened.session };
}

async function drawMap(api: ReviewApi, session: ReviewSession['session']) {
  const handle = await api.startAgent(session, 'cartographer', {
    extraInstructions: null,
    regenerateBaseMap: false,
  });
  if (!handle) throw new Error('cartographer not started');
  await collect(handle.events);
}

const edgeEnds = (graph: Diagram) => graph.edges.map((e) => `${e.from} -> ${e.to}`);
const nodeIds = (graph: Diagram) => graph.nodes.map((n) => n.id);
function roundTrip(value: unknown): unknown {
  const text = JSON.stringify(value);
  return JSON.parse(text);
}

describe('the review API map contract', () => {
  it('has no map for a session before the Cartographer has run', async () => {
    const { api, session } = await openApi();

    expect(api.sessionMap(session)).toBeNull();
  });

  it("returns the Cartographer's map once its run has ended", async () => {
    const { api, session } = await openApi();
    await drawMap(api, session);

    const map = api.sessionMap(session);
    if (!map) throw new Error('no map');
    expect(nodeIds(map.graph)).toStrictEqual(expect.arrayContaining(nodeIds(GRAPH)));
    expect(edgeEnds(map.graph)).toStrictEqual(expect.arrayContaining(edgeEnds(GRAPH)));
    for (const part of [map.layout.positions, map.layout.layers, map.layout.groups])
      expect(part).toBeTypeOf('object');
    expect(map.stale).toBe(false);
    expectTypeOf(map).toExtend<{ graph: Diagram; layout: DiagramLayout; stale: boolean }>();
  });

  it('gives null, not an error, for a session id with no row', async () => {
    const { api, session } = await openApi();

    expect(api.sessionMap({ ...session, id: session.id + 1000 })).toBeNull();
  });

  it('still reads the map of a closed session', async () => {
    const { api, session } = await openApi();
    await drawMap(api, session);
    await opened?.closeSession();

    const map = api.sessionMap(session);
    if (!map) throw new Error('no map');
    expect(nodeIds(map.graph)).toStrictEqual(expect.arrayContaining(nodeIds(GRAPH)));
  });

  it("sends comments and a run's id, agent and status through JSON unchanged", async () => {
    const { api, session } = await openApi();
    const handle = await api.startReview(session);
    const events = await collect(handle.events);

    const comments = events.filter((e) => e.type === 'comment');
    const ended = events.flatMap((e) => (e.type === 'agent-ended' ? [e.run] : []));
    expect(comments.length).toBeGreaterThan(0);
    expect(ended.length).toBeGreaterThan(0);
    for (const e of comments) expect(roundTrip(e)).toStrictEqual(e);
    for (const { id, agentKey, status } of ended)
      expect(roundTrip({ id, agentKey, status })).toStrictEqual({ id, agentKey, status });
  });
});

expectTypeOf<ReviewApi['sessionMap']>().returns.toEqualTypeOf<SessionMapView | null>();
