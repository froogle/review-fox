import { describe, expect, it } from 'vitest';

import type { ReviewComment } from './comments';
import type { SessionEvent } from './sessionEvent';
import type { AgentRun } from './storedRuns';
import { type ReviewEvent, watchRuns } from './watchRuns';

function stream() {
  const listeners = new Set<(e: SessionEvent) => void>();
  return {
    subscribe: (fn: (e: SessionEvent) => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    push: (...events: SessionEvent[]) => {
      for (const e of events) for (const fn of listeners) fn(e);
    },
    listeners: () => listeners.size,
  };
}

const aRun = (id: number, status: AgentRun['status'] = 'working'): AgentRun => ({
  id,
  sessionId: 1,
  agentKey: `agent-${id}`,
  name: `Agent ${id}`,
  model: 'opus',
  status,
  step: null,
  verdict: null,
  startedAt: '2026-12-01T12:00:00.000Z',
  finishedAt: null,
  inputTokens: 0,
  freshInputTokens: null,
  cacheReadTokens: null,
  cacheCreationTokens: null,
  numTurns: null,
  outputTokens: 0,
  costUsd: null,
  summary: null,
  error: null,
  extraInstructions: null,
  headSha: null,
  provider: 'claude-code',
  findings: [],
  rulesUsed: [],
  rulesSent: [],
});

const aComment = (id: number, runId: number): ReviewComment => ({
  id,
  runId,
  agent: { key: `agent-${runId}`, name: `Agent ${runId}` },
  file: 'src/api.ts',
  line: 10,
  endLine: null,
  severity: 'major',
  title: 'SQL injection',
  body: 'Bind the params.',
  suggestedFix: null,
  duplicate: false,
  source: { provider: 'claude-code', model: 'opus', rules: [], runTokens: 'unknown' },
});

const comment = (id: number, runId: number): SessionEvent => ({
  event: 'comment',
  data: aComment(id, runId),
});
const runEvent = (id: number, status: AgentRun['status']): SessionEvent => ({
  event: 'run',
  data: aRun(id, status),
});
const transcript = (runId: number): SessionEvent => ({
  event: 'transcript',
  data: { runId, agentKey: `agent-${runId}`, seq: 1, entry: { kind: 'text', text: 'thinking' } },
});

async function read(events: AsyncIterable<ReviewEvent>): Promise<string[]> {
  const seen: string[] = [];
  for await (const e of events) {
    seen.push(
      e.type === 'comment' ? `comment ${e.comment.id}` : `ended ${e.run.id} ${e.run.status}`,
    );
  }
  return seen;
}

describe('watchRuns', () => {
  it('delivers what was pushed before track once track names the runs, only for those runs', async () => {
    const s = stream();
    const watch = watchRuns(s.subscribe, new AbortController().signal);

    s.push(comment(11, 1), comment(31, 3), runEvent(1, 'done'));
    watch.track([aRun(1)]);

    expect(await read(watch.events)).toEqual(['comment 11', 'ended 1 done']);
  });

  it('ends a run already failed when tracked, and yields nothing after it', async () => {
    const s = stream();
    const watch = watchRuns(s.subscribe, new AbortController().signal);

    watch.track([aRun(1, 'error')]);
    s.push(comment(11, 1), runEvent(1, 'done'));

    expect(await read(watch.events)).toEqual(['ended 1 error']);
  });

  it('ends at once and stops listening when tracking no runs', async () => {
    const s = stream();
    const watch = watchRuns(s.subscribe, new AbortController().signal);

    watch.track([]);

    expect(s.listeners()).toBe(0);
    expect(await read(watch.events)).toEqual([]);
  });

  it('never yields transcript entries', async () => {
    const s = stream();
    const watch = watchRuns(s.subscribe, new AbortController().signal);

    s.push(transcript(1));
    watch.track([aRun(1)]);
    s.push(transcript(1), comment(11, 1), transcript(1), runEvent(1, 'done'));

    expect(await read(watch.events)).toEqual(['comment 11', 'ended 1 done']);
  });

  it("does not yield another run's comments or endings", async () => {
    const s = stream();
    const watch = watchRuns(s.subscribe, new AbortController().signal);

    watch.track([aRun(1)]);
    s.push(comment(31, 3), runEvent(3, 'done'), comment(11, 1), runEvent(1, 'done'));

    expect(await read(watch.events)).toEqual(['comment 11', 'ended 1 done']);
  });

  it('stops listening once the last tracked run ends, even when nothing reads the events', () => {
    const s = stream();
    const watch = watchRuns(s.subscribe, new AbortController().signal);

    watch.track([aRun(1), aRun(2)]);
    s.push(runEvent(1, 'done'));
    expect(s.listeners()).toBe(1);

    s.push(runEvent(2, 'error'));
    expect(s.listeners()).toBe(0);
  });

  it('ends and stops listening when its signal aborts', async () => {
    const s = stream();
    const stop = new AbortController();
    const watch = watchRuns(s.subscribe, stop.signal);

    watch.track([aRun(1)]);
    stop.abort();

    expect(s.listeners()).toBe(0);
    await expect(read(watch.events)).resolves.toEqual([]);
  });

  it('ends and stops listening when closed', async () => {
    const s = stream();
    const watch = watchRuns(s.subscribe, new AbortController().signal);

    watch.close();

    expect(s.listeners()).toBe(0);
    expect(await read(watch.events)).toEqual([]);
  });

  it('keeps every comment and ending in order for a reader that starts after all runs ended', async () => {
    const s = stream();
    const watch = watchRuns(s.subscribe, new AbortController().signal);

    watch.track([aRun(1), aRun(2)]);
    s.push(
      comment(11, 1),
      comment(21, 2),
      runEvent(2, 'done'),
      comment(12, 1),
      runEvent(1, 'done'),
    );

    expect(await read(watch.events)).toEqual([
      'comment 11',
      'comment 21',
      'ended 2 done',
      'comment 12',
      'ended 1 done',
    ]);
  });
});
